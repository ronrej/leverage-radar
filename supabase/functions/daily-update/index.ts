// Daily EOD pipeline: fetch → validate → volatility → targets → signals → store → notify → log.
// Invoked by Supabase Cron after the US close; idempotent per NY session; safe to re-run.
import {
  addDays, detectMarketEvents, eventKey, exceedsBand, expectedLatestSession, prevTradingDay, validateBars, type Sym,
} from "../_shared/core/index.ts";
import { cors, isAuthorizedJob, json, loadMarketData, serviceClient, SYMS, trackedConfigs, upsertBars } from "../_shared/db.ts";
import { fetchWithFallback } from "../_shared/providers/index.ts";
import { deliver, type Message, type Prefs } from "../_shared/notify/index.ts";
import { advanceTrackers, computeRvAll, fillExecPrices, loadUsers, rebalanceMessage, storeVolatility, userPortfolioWeight } from "../_shared/pipeline.ts";

type DB = ReturnType<typeof serviceClient>;

async function broadcast(db: DB, msg: Message, onlyUsers?: Set<string>) {
  const { prefs } = await loadUsers(db);
  const res: Record<string, unknown> = {};
  for (const p of prefs as unknown as Prefs[]) if (!onlyUsers || onlyUsers.has(p.user_id)) res[p.user_id] = await deliver(db, p, msg);
  return res;
}

async function watchdog(db: DB) {
  const expected = expectedLatestSession(new Date(), 60);
  const { data } = await db.from("job_execution_logs").select("session_date").eq("job", "daily-update").eq("status", "success").order("session_date", { ascending: false }).limit(1).maybeSingle();
  const last = data?.session_date ?? null;
  const limit = prevTradingDay(expected);
  if (!last || last < limit) {
    const msg = { type: "data_stale", eventKey: eventKey("data_stale", expected, "watchdog"), early: true,
      title: "נתוני השוק אינם מעודכנים", body: `העדכון המוצלח האחרון: ${last ?? "אין"}. צפוי: ${expected}. לא יופקו איתותים חדשים עד לתיקון.` };
    return json({ status: "alert", last, expected, sent: await broadcast(db, msg) });
  }
  return json({ status: "ok", last, expected });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (!isAuthorizedJob(req)) return json({ error: "unauthorized" }, 401);
  const body = await req.json().catch(() => ({})) as { mode?: string; session?: string; force?: boolean };
  const db = serviceClient();
  if (body.mode === "watchdog") return watchdog(db);

  const session = body.session ?? expectedLatestSession(new Date(), 60);
  if (!body.force) {
    const { data } = await db.from("job_execution_logs").select("id").eq("job", "daily-update").eq("session_date", session).eq("status", "success").limit(1);
    if (data?.length) return json({ status: "skipped", reason: "session already processed", session });
  }
  const { count } = await db.from("job_execution_logs").select("id", { count: "exact", head: true }).eq("job", "daily-update").eq("session_date", session);
  const { data: log } = await db.from("job_execution_logs").insert({ job: "daily-update", session_date: session, status: "running", attempts: (count ?? 0) + 1 }).select("id").single();
  const details: Record<string, unknown> = {};
  const finish = async (status: string, error?: string) => {
    await db.from("job_execution_logs").update({ status, finished_at: new Date().toISOString(), details, error: error ?? null }).eq("id", log!.id);
    return json({ status, session, details, error }, status === "failed" ? 500 : 200);
  };

  try {
    // 1. fetch market data (incremental, with retry + provider fallback)
    const fetched: Record<string, unknown> = {};
    for (const s of SYMS) {
      const { data: last } = await db.from("market_prices").select("date").eq("symbol", s).order("date", { ascending: false }).limit(1).maybeSingle();
      if (!last) { fetched[s] = "no history — run the backfill function first"; continue; }
      try {
        const r = await fetchWithFallback(s, addDays(last.date, -7), session);
        const bars = r.bars.filter((b) => b.date <= session);
        await upsertBars(db, s, bars, r.source);
        fetched[s] = { source: r.source, bars: bars.length, latest: bars[bars.length - 1]?.date, fallbackErrors: r.errors };
      } catch (e) { fetched[s] = { error: (e as Error).message }; }
    }
    details.fetch = fetched;

    // 2. validate integrity & freshness — no new signals on bad/stale data
    const { bars, data } = await loadMarketData(db, addDays(session, -900));
    const checks = Object.fromEntries((["QQQ", "QLD", "TQQQ"] as Sym[]).map((s) => [s, validateBars(bars[s].slice(-80), session)]));
    details.validation = checks;
    const bad = Object.entries(checks).filter(([, c]) => !c.ok);
    if (bad.length) {
      const stale = bad.some(([, c]) => c.stale);
      details.notifications = await broadcast(db, {
        type: "data_stale", eventKey: eventKey("data_stale", session), early: true,
        title: stale ? "נתוני השוק אינם מעודכנים" : "נתוני שוק לא תקינים",
        body: `סשן ${session}: ${bad.map(([s, c]) => `${s}: ${c.issues.slice(0, 2).join("; ")}`).join(" | ")}. לא הופק איתות חדש; ננסה שוב בריצה הבאה.`,
      });
      return await finish(stale ? "stale" : "failed", "data validation failed");
    }

    // 3. volatility metrics
    details.volRows = await storeVolatility(db, data, addDays(session, -10));
    const rv = computeRvAll(data);
    const i = data.dates.indexOf(session);
    const dm = (k: number) => ({ date: data.dates[k], rv5: rv[5][k], rv15: rv[15][k], rv20: rv[20][k], rv60: rv[60][k],
      ret: data.close.QQQ[k - 1] > 0 ? data.close.QQQ[k] / data.close.QQQ[k - 1] - 1 : null });

    // 4–6. targets, signal checks, storage (append-only)
    const configs = await trackedConfigs(db);
    const tracked = await advanceTrackers(db, data, configs, "live");
    details.trackers = tracked.map((t) => ({ key: t.config.key, v: t.config.version, newRows: t.rows.length, signals: t.signals.map((s) => s.eventKey) }));
    details.execFilled = await fillExecPrices(db, bars);

    // 7. notifications
    const { prefs, settings, holdings } = await loadUsers(db);
    const today = tracked.map((t) => ({ t, row: t.rows.find((r) => r.date === session) })).filter((x) => x.row);
    const notif: Record<string, unknown> = {};
    for (const p of prefs as unknown as Prefs[]) {
      const st = settings.find((s) => s.user_id === p.user_id);
      const active = today.find((x) => x.t.config.key === (st?.active_strategy_key ?? "rv15_adaptive")) ?? today[0];
      const msgs: Message[] = [];
      if (i > 0) {
        const prevRow = active ? (await db.from("strategy_daily").select("target_w").eq("config_id", active.t.config.id).lt("date", session).order("date", { ascending: false }).limit(1).maybeSingle()).data : null;
        const targets = active ? [{ strategyKey: active.t.config.key, today: active.row!.target, prev: prevRow?.target_w ?? null }] : [];
        for (const e of detectMarketEvents(dm(i), dm(i - 1), targets)) msgs.push({ type: e.type, eventKey: e.key, title: e.title, body: e.body, early: e.early });
      }
      if (active?.row?.isRebalanceDay) {
        const c = active.t.config, r = active.row;
        const m = rebalanceMessage(c, r);
        msgs.push({ type: "rebalance_day", eventKey: eventKey("rebalance_day", session, `${c.key}:v${c.version}`), early: false, ...m });
        const h = holdings.filter((x) => x.user_id === p.user_id);
        const pw = userPortfolioWeight(h, bars);
        const band = c.key === "rv20_conservative" ? (st?.conservative_band ?? c.params.band) : c.params.band;
        if (pw.wT != null && exceedsBand(pw.wT, r.target, band)) {
          msgs.push({ type: "portfolio_out_of_band", eventKey: eventKey("portfolio_out_of_band", session, p.user_id), early: false,
            title: "התיק שלך חורג מרצועת אי־המסחר",
            body: `TQQQ בתיק: ${(pw.wT * 100).toFixed(1)}% · יעד: ${(r.target * 100).toFixed(0)}% · רצועה: ${(band * 100).toFixed(0)}pp.\nפתח את מחשבון התיק לכמויות מדויקות. ביצוע: יום המסחר הבא.` });
        }
      }
      const res: Record<string, unknown> = {};
      for (const m of msgs) res[m.eventKey] = await deliver(db, p, m);
      notif[p.user_id] = res;
    }
    details.notifications = notif;
    // record delivery status on official signals
    for (const t of tracked) for (const s of t.signals.filter((x) => x.kind === "official" && x.row.date === session)) {
      const key = eventKey("rebalance_day", session, `${t.config.key}:v${t.config.version}`);
      const { data: logs } = await db.from("notification_logs").select("channel,status,user_id").eq("event_key", key);
      await db.from("strategy_signals").update({ notification_status: { logs: logs ?? [] } }).eq("event_key", s.eventKey);
    }

    // portfolio snapshots
    const users = [...new Set(holdings.map((h) => h.user_id))];
    for (const u of users) {
      const pw = userPortfolioWeight(holdings.filter((h) => h.user_id === u), bars);
      const st = settings.find((s) => s.user_id === u);
      const tgt = today.find((x) => x.t.config.key === (st?.active_strategy_key ?? "rv15_adaptive"))?.row?.target ?? null;
      await db.from("portfolio_snapshots").upsert({ user_id: u, date: session, qld_units: pw.qld, tqqq_units: pw.tqqq, cash: pw.cash, value: pw.value, w_tqqq: pw.wT ?? 0, target_w: tgt }, { onConflict: "user_id,date" });
    }

    // 8. log
    return await finish("success");
  } catch (e) {
    console.error(e);
    return await finish("failed", (e as Error).message);
  }
});
