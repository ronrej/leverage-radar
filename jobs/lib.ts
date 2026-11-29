// Daily pipeline for the GitHub-only deployment. Pure logic with injected IO → fully testable.
// Files (committed to the repo, served by GitHub Pages):
//   data/prices/<SYM>.csv   date,open,high,low,close,adj_close  (full history, rewritten each run)
//   data/signals.json       append-only official + early-warning signals
//   data/notified.json      dedupe keys of alerts already sent
//   data/runs.json          last runs (status, session, details)
import {
  alignMarketData, CONSERVATIVE, detectMarketEvents, eventKey, exceedsBand, expectedLatestSession, formatRebalanceAlert,
  nextTradingDay, prevTradingDay, PRIMARY, reasonFor, rvSeries, trackStrategy, validateBars,
  type Bar, type StrategyDef, type Sym,
} from "../supabase/functions/_shared/core/index.ts";
import type { Provider } from "./providers.ts";

export const SYMS: Sym[] = ["QQQ", "QLD", "TQQQ", "SPY"];
export const STRATEGIES: StrategyDef[] = [PRIMARY, CONSERVATIVE];

export interface Signal {
  event_key: string; created_at: string; signal_date: string; strategy_key: string; strategy_version: number;
  kind: "official" | "early_warning"; status: string; rv: number; prev_tqqq: number; new_tqqq: number;
  reason: string; source: "live" | "backfill"; exec_date: string | null; exec_price_qld: number | null; exec_price_tqqq: number | null; notified: boolean;
}
export interface Run { id: string; job: string; session_date: string; status: "success" | "stale" | "failed" | "skipped" | "test"; attempts: number; started_at: string; finished_at: string; details: Record<string, unknown>; error: string | null }

export interface IO {
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  send(text: string): Promise<void>;          // Telegram
  log(msg: string): void;
}

export interface Options {
  now: Date; providers: Provider[]; force?: boolean; test?: boolean;
  alertStrategies: string[];                  // e.g. ["rv15_adaptive"]
  holdings?: { qld: number; tqqq: number } | null;
}

const toCsv = (bars: Bar[]) => "date,open,high,low,close,adj_close\n" + bars.map((b) => [b.date, b.open, b.high, b.low, b.close, b.adjClose].map((x) => (typeof x === "number" ? +x.toPrecision(10) : x)).join(",")).join("\n") + "\n";
export const fromCsv = (t: string): Bar[] => t.trim().split("\n").slice(1).filter(Boolean).map((l) => { const [date, o, h, lo, c, a] = l.split(","); return { date, open: +o, high: +h, low: +lo, close: +c, adjClose: +a }; });
const readJSON = async <T>(io: IO, p: string, fb: T): Promise<T> => { const t = await io.readText(p); if (!t) return fb; try { return JSON.parse(t) as T; } catch { return fb; } };
const pct = (x: number, d = 0) => `${(x * 100).toFixed(d)}%`;

export function parseHoldings(s?: string): { qld: number; tqqq: number } | null {
  if (!s) return null;
  const m = Object.fromEntries(s.split(",").map((p) => p.split(":").map((x) => x.trim().toUpperCase())).filter((p) => p.length === 2));
  const qld = +(m.QLD ?? 0), tqqq = +(m.TQQQ ?? 0);
  return qld > 0 || tqqq > 0 ? { qld, tqqq } : null;
}

async function fetchSymbol(sym: Sym, providers: Provider[], io: IO) {
  const errors: string[] = [];
  for (const p of providers) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const bars = await p.fetch(sym);
        if (bars.length > 100) return { bars: dedupe(bars), source: p.name, errors };
        throw new Error("too few bars");
      } catch (e) {
        errors.push(`${p.name}#${attempt + 1}: ${(e as Error).message}`);
        if (attempt < 2) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      }
    }
    io.log(`${sym}: ${p.name} failed, falling back`);
  }
  throw new Error(`${sym}: all providers failed — ${errors.join(" | ")}`);
}
const dedupe = (b: Bar[]) => { const m = new Map(b.map((x) => [x.date, x])); return [...m.values()].sort((a, c) => a.date.localeCompare(c.date)); };

export async function runDaily(io: IO, o: Options): Promise<Run> {
  const started = o.now.toISOString();
  const runs = await readJSON<Run[]>(io, "data/runs.json", []);
  const session = expectedLatestSession(o.now, 60);
  const finish = async (status: Run["status"], details: Record<string, unknown>, error: string | null = null) => {
    const run: Run = { id: started, job: o.test ? "test" : "daily-update", session_date: session, status, attempts: runs.filter((r) => r.session_date === session && r.job === "daily-update").length + 1, started_at: started, finished_at: new Date().toISOString(), details, error };
    await io.writeText("data/runs.json", JSON.stringify([run, ...runs].slice(0, 90), null, 1));
    return run;
  };

  if (o.test) {
    await io.send("LEVERAGE RADAR\n\n✅ התראת בדיקה — הבוט מחובר ומוכן.\nאיתותים יישלחו לכאן אחרי סגירת המסחר בארה״ב.");
    return finish("test", { telegram: "sent" });
  }
  if (!o.force && runs.some((r) => r.job === "daily-update" && r.session_date === session && r.status === "success")) {
    io.log(`session ${session} already processed`);
    return { id: started, job: "daily-update", session_date: session, status: "skipped", attempts: 0, started_at: started, finished_at: started, details: {}, error: null };
  }

  const details: Record<string, unknown> = {};
  const notified = new Set(await readJSON<string[]>(io, "data/notified.json", []));
  const sendOnce = async (key: string, text: string) => {
    if (notified.has(key)) return "duplicate";
    try { await io.send(text); notified.add(key); return "sent"; } catch (e) { io.log(`telegram failed: ${(e as Error).message}`); return "failed"; }
  };
  const saveNotified = () => io.writeText("data/notified.json", JSON.stringify([...notified].slice(-1000)));

  try {
    // 1. fetch
    const bars = {} as Record<Sym, Bar[]>;
    const fetchInfo: Record<string, unknown> = {};
    for (const s of SYMS) {
      try {
        const r = await fetchSymbol(s, o.providers, io);
        bars[s] = r.bars.filter((b) => b.date <= session);
        fetchInfo[s] = { source: r.source, bars: bars[s].length, latest: bars[s].at(-1)?.date };
      } catch (e) {
        const prev = await io.readText(`data/prices/${s}.csv`);
        bars[s] = prev ? fromCsv(prev) : [];
        fetchInfo[s] = { error: (e as Error).message, keptStored: bars[s].length };
      }
    }
    details.fetch = fetchInfo;

    // 2. validate
    const checks = Object.fromEntries((["QQQ", "QLD", "TQQQ"] as Sym[]).map((s) => [s, validateBars(bars[s].slice(-80), session)]));
    details.validation = Object.fromEntries(Object.entries(checks).map(([k, c]) => [k, { ok: c.ok, latest: c.latest, issues: c.issues.slice(0, 5) }]));
    for (const s of SYMS) if (bars[s].length) await io.writeText(`data/prices/${s}.csv`, toCsv(bars[s]));
    const bad = Object.entries(checks).filter(([, c]) => !c.ok);
    if (bad.length) {
      const stale = bad.some(([, c]) => c.stale);
      details.telegram = await sendOnce(eventKey("data_stale", session), `LEVERAGE RADAR · Early Warning\n\n${stale ? "נתוני השוק אינם מעודכנים" : "נתוני שוק לא תקינים"} (סשן ${session}).\n${bad.map(([s, c]) => `${s}: ${c.issues[0] ?? ""}`).join("\n")}\nלא הופק איתות חדש. ננסה שוב בריצה הבאה.`);
      await saveNotified();
      return finish(stale ? "stale" : "failed", details, "data validation failed");
    }

    // 3–5. volatility, targets, signals
    const data = alignMarketData(bars);
    const rv = { 5: rvSeries(data.close.QQQ, 5), 15: rvSeries(data.close.QQQ, 15), 20: rvSeries(data.close.QQQ, 20), 60: rvSeries(data.close.QQQ, 60) };
    const i = data.dates.indexOf(session);
    const signals = await readJSON<Signal[]>(io, "data/signals.json", []);
    const firstRun = signals.length === 0;
    const keys = new Set(signals.map((s) => s.event_key));
    const openOf = (s: Sym, d: string | null) => (d ? bars[s].find((b) => b.date === d)?.open ?? null : null);
    const todayRows: Record<string, ReturnType<typeof trackStrategy>[number] | undefined> = {};
    const prevTargets: Record<string, number | null> = {};
    const added: string[] = [];
    for (const st of STRATEGIES) {
      const rows = trackStrategy(data, rvSeries(data.close.QQQ, st.params.window), st.params, null);
      todayRows[st.key] = rows.find((r) => r.date === session);
      prevTargets[st.key] = rows.find((r) => r.date === prevTradingDay(session))?.target ?? null;
      let prevStatus = "HOLD";
      for (const r of rows) {
        const official = r.kind === "official";
        const early = r.kind === "early_warning" && r.status !== prevStatus && r.date === session;
        prevStatus = r.status;
        if (!official && !early) continue;
        const key = `${r.kind}:${st.key}:v1:${r.date}`;
        if (keys.has(key)) continue;
        if (official && !firstRun && r.date < prevTradingDay(session)) continue; // never back-insert old history after first run
        const ex = official ? nextTradingDay(r.date) : null;
        signals.push({ event_key: key, created_at: new Date().toISOString(), signal_date: r.date, strategy_key: st.key, strategy_version: 1, kind: r.kind as Signal["kind"],
          status: r.status, rv: r.rv, prev_tqqq: r.modelW, new_tqqq: r.target, reason: r.explanation, source: firstRun && r.date < session ? "backfill" : "live",
          exec_date: ex, exec_price_qld: openOf("QLD", ex), exec_price_tqqq: openOf("TQQQ", ex), notified: false });
        keys.add(key); added.push(key);
      }
    }
    // fill theoretical fills that became available
    for (const s of signals) if (s.exec_date && s.exec_price_qld == null) { s.exec_price_qld = openOf("QLD", s.exec_date); s.exec_price_tqqq = openOf("TQQQ", s.exec_date); }
    details.newSignals = added.length > 20 ? `${added.length} (backfill)` : added;

    // 6. alerts (today's session only)
    const sent: Record<string, string> = {};
    if (i > 0) {
      const dm = (k: number) => ({ date: data.dates[k], rv5: rv[5][k], rv15: rv[15][k], rv20: rv[20][k], rv60: rv[60][k], ret: data.close.QQQ[k] / data.close.QQQ[k - 1] - 1 });
      const targets = o.alertStrategies.filter((k) => todayRows[k]).map((k) => ({ strategyKey: k, today: todayRows[k]!.target, prev: prevTargets[k] }));
      for (const e of detectMarketEvents(dm(i), dm(i - 1), targets)) sent[e.key] = await sendOnce(e.key, `LEVERAGE RADAR · Early Warning\n\n${e.title}\n${e.body}\n\nSignal Date: ${session}`);
    }
    for (const k of o.alertStrategies) {
      const r = todayRows[k], st = STRATEGIES.find((s) => s.key === k);
      if (!r || !st || !r.isRebalanceDay) continue;
      const key = eventKey("rebalance_day", session, `${k}:v1`);
      const text = r.kind === "official"
        ? formatRebalanceAlert({ rvLabel: `RV${st.params.window}`, rv: r.rv, targetTqqq: r.target, currentTqqq: r.modelW, date: session, reason: reasonFor(r.rv, r.direction) }) + `\n\n(${st.name})`
        : `LEVERAGE RADAR\n\nMonthly Check — HOLD (${st.name})\n\nRV${st.params.window}: ${pct(r.rv, 1)}\nTarget TQQQ ${pct(r.target)} · Model ${pct(r.modelW)}\nאין צורך בפעולה — בתוך רצועת אי־המסחר.\n\nSignal Date: ${session}`;
      sent[key] = await sendOnce(key, text);
      const sig = signals.find((s) => s.event_key === `official:${k}:v1:${session}`);
      if (sig && sent[key] === "sent") sig.notified = true;
      if (o.holdings) {
        const q = bars.QLD.at(-1)!.close, t = bars.TQQQ.at(-1)!.close;
        const wT = (o.holdings.tqqq * t) / (o.holdings.tqqq * t + o.holdings.qld * q);
        if (exceedsBand(wT, r.target, st.params.band)) {
          const pk = eventKey("portfolio_out_of_band", session, k);
          sent[pk] = await sendOnce(pk, `LEVERAGE RADAR\n\nהתיק שלך חורג מרצועת אי־המסחר\nTQQQ בתיק: ${pct(wT, 1)} · יעד: ${pct(r.target)}\nביצוע: יום המסחר הבא. כמויות מדויקות במחשבון התיק באתר.`);
        }
      }
    }
    details.telegram = sent;
    details.today = Object.fromEntries(Object.entries(todayRows).map(([k, r]) => [k, r && { rv: r.rv, target: r.target, model: r.modelW, status: r.status, kind: r.kind }]));
    await io.writeText("data/signals.json", JSON.stringify(signals, null, 1));
    await saveNotified();
    return finish("success", details);
  } catch (e) {
    await saveNotified();
    return finish("failed", details, (e as Error).message);
  }
}
