// Steps shared by daily-update and backfill.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  addDays, effectiveLeverage, exceedsBand, formatRebalanceAlert, isRebalanceDay, nextTradingDay, reasonFor,
  rvSeries, RV_WINDOWS, trackStrategy, volRegime, type Bar, type MarketData, type Sym, type TrackerRow,
} from "./core/index.ts";
import { type ConfigRow, selectAll } from "./db.ts";

export function computeRvAll(data: MarketData) {
  const m: Record<number, (number | null)[]> = {};
  for (const w of RV_WINDOWS) m[w] = rvSeries(data.close.QQQ, w);
  return m;
}

export async function storeVolatility(db: SupabaseClient, data: MarketData, fromDate: string) {
  const rv = computeRvAll(data);
  const rows: Record<string, unknown>[] = [];
  data.dates.forEach((d, i) => {
    if (d < fromDate || !(data.close.QQQ[i] > 0)) return;
    const prev = data.close.QQQ[i - 1];
    rows.push({
      date: d, close: data.close.QQQ[i], ret: prev > 0 ? Math.log(data.close.QQQ[i] / prev) : null,
      rv5: rv[5][i], rv10: rv[10][i], rv15: rv[15][i], rv20: rv[20][i], rv30: rv[30][i], rv60: rv[60][i],
      regime: rv[20][i] != null ? volRegime(rv[20][i]!) : null, computed_at: new Date().toISOString(),
    });
  });
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from("volatility_metrics").upsert(rows.slice(i, i + 500), { onConflict: "date" });
    if (error) throw error;
  }
  return rows.length;
}

export interface NewSignal { config: ConfigRow; row: TrackerRow; prevW: number; eventKey: string; kind: "official" | "early_warning" }

/** Advance each strategy's model portfolio from its last stored state; append new signals (never rewrites). */
export async function advanceTrackers(db: SupabaseClient, data: MarketData, configs: ConfigRow[], source: "live" | "backfill") {
  const out: { config: ConfigRow; rows: TrackerRow[]; signals: NewSignal[] }[] = [];
  for (const c of configs) {
    const { data: last } = await db.from("strategy_daily").select("date,model_w,pending_w,status").eq("config_id", c.id).order("date", { ascending: false }).limit(1).maybeSingle();
    const rv = rvSeries(data.close.QQQ, c.params.window);
    const rows = trackStrategy(data, rv, c.params, last ? { date: last.date, modelW: last.model_w, pending: last.pending_w } : null);
    if (!rows.length) { out.push({ config: c, rows, signals: [] }); continue; }
    const dbRows = rows.map((r) => ({ date: r.date, config_id: c.id, rv: r.rv, target_w: r.target, model_w: r.modelW, deviation: r.deviation,
      status: r.status, kind: r.kind, is_rebalance_day: r.isRebalanceDay, pending_w: r.pending, explanation: r.explanation }));
    for (let i = 0; i < dbRows.length; i += 500) {
      const { error } = await db.from("strategy_daily").upsert(dbRows.slice(i, i + 500), { onConflict: "config_id,date" });
      if (error) throw error;
    }
    const signals: NewSignal[] = [];
    let prevStatus = last?.status ?? "HOLD";
    for (const r of rows) {
      if (r.kind === "official") signals.push({ config: c, row: r, prevW: r.modelW, kind: "official", eventKey: `official:${c.key}:v${c.version}:${r.date}` });
      else if (r.kind === "early_warning" && r.status !== prevStatus && source === "live")
        signals.push({ config: c, row: r, prevW: r.modelW, kind: "early_warning", eventKey: `early:${c.key}:v${c.version}:${r.status}:${r.date}` });
      prevStatus = r.status;
    }
    const ins = signals.map((s) => ({
      event_key: s.eventKey, signal_date: s.row.date, config_id: c.id, strategy_key: c.key, strategy_version: c.version,
      kind: s.kind, status: s.row.status, rv: s.row.rv, prev_tqqq: s.prevW, new_tqqq: s.row.target,
      reason: s.row.explanation, source, exec_date: nextTradingDay(s.row.date),
    }));
    for (let i = 0; i < ins.length; i += 500) {
      const { error } = await db.from("strategy_signals").upsert(ins.slice(i, i + 500), { onConflict: "event_key", ignoreDuplicates: true });
      if (error) throw error;
    }
    out.push({ config: c, rows, signals });
  }
  return out;
}

/** Fill theoretical next-open execution prices once that session exists. */
export async function fillExecPrices(db: SupabaseClient, bars: Record<Sym, Bar[]>) {
  const { data: pending } = await db.from("strategy_signals").select("id,exec_date").is("exec_price_qld", null).eq("kind", "official").limit(1000);
  const byDate = (s: Sym) => new Map(bars[s].map((b) => [b.date, b.open]));
  const q = byDate("QLD"), t = byDate("TQQQ");
  let n = 0;
  for (const p of pending ?? []) {
    const oq = q.get(p.exec_date), ot = t.get(p.exec_date);
    if (oq && ot) { await db.from("strategy_signals").update({ exec_price_qld: oq, exec_price_tqqq: ot }).eq("id", p.id); n++; }
  }
  return n;
}

export function rebalanceMessage(c: ConfigRow, r: TrackerRow) {
  const label = `RV${c.params.window}`;
  if (r.kind === "official") {
    return { title: `Monthly Rebalance Signal — ${c.name}`, body: formatRebalanceAlert({ rvLabel: label, rv: r.rv, targetTqqq: r.target, currentTqqq: r.modelW, date: r.date, reason: reasonFor(r.rv, r.direction) }) };
  }
  return { title: `Monthly check — HOLD (${c.name})`, body: `${label}: ${(r.rv * 100).toFixed(1)}%\nTarget TQQQ ${(r.target * 100).toFixed(0)}% · Model ${(r.modelW * 100).toFixed(0)}%\nNo action — within the no-trade band.\nSignal Date: ${r.date}` };
}

export function userPortfolioWeight(holdings: { symbol: string; units: number }[], bars: Record<Sym, Bar[]>) {
  const px = (s: Sym) => bars[s][bars[s].length - 1]?.close ?? 0; // raw close for valuation
  const u = (s: string) => holdings.find((h) => h.symbol === s)?.units ?? 0;
  const qv = u("QLD") * px("QLD"), tv = u("TQQQ") * px("TQQQ"), cash = u("CASH");
  const inv = qv + tv;
  return { qld: u("QLD"), tqqq: u("TQQQ"), cash, value: inv + cash, wT: inv > 0 ? tv / inv : null, lev: inv > 0 ? effectiveLeverage(tv / inv) : null };
}

export async function loadUsers(db: SupabaseClient) {
  const prefs = await selectAll<Record<string, unknown>>((a, b) => db.from("notification_preferences").select("*").range(a, b));
  const settings = await selectAll<{ user_id: string; active_strategy_key: string; conservative_band: number }>((a, b) => db.from("user_settings").select("*").range(a, b));
  const holdings = await selectAll<{ user_id: string; symbol: string; units: number; cost_basis: number }>((a, b) => db.from("portfolio_holdings").select("*").range(a, b));
  return { prefs, settings, holdings };
}

export { addDays, exceedsBand, isRebalanceDay };
