// One-time (or repair) history load: full EOD history for QQQ/QLD/TQQQ/SPY, all volatility metrics,
// and the model-portfolio history of each tracked strategy (only if it has no history yet — never rewrites).
// Body: { "from": "1999-03-10", "symbols": ["QQQ",...], "skipTrackers": false }
import { addDays, expectedLatestSession, type Sym } from "../_shared/core/index.ts";
import { cors, isAuthorizedJob, json, loadMarketData, serviceClient, SYMS, trackedConfigs, upsertBars } from "../_shared/db.ts";
import { fetchWithFallback } from "../_shared/providers/index.ts";
import { advanceTrackers, fillExecPrices, storeVolatility } from "../_shared/pipeline.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (!isAuthorizedJob(req)) return json({ error: "unauthorized" }, 401);
  const body = await req.json().catch(() => ({})) as { from?: string; symbols?: Sym[]; skipTrackers?: boolean };
  const db = serviceClient();
  const to = expectedLatestSession(new Date(), 60);
  const from = body.from ?? "1999-03-10";
  const { data: log } = await db.from("job_execution_logs").insert({ job: "backfill", session_date: to, status: "running" }).select("id").single();
  const details: Record<string, unknown> = {};
  try {
    for (const s of body.symbols ?? SYMS) {
      const r = await fetchWithFallback(s, from, to);
      await upsertBars(db, s, r.bars, r.source);
      details[s] = { source: r.source, bars: r.bars.length, first: r.bars[0]?.date, last: r.bars[r.bars.length - 1]?.date };
    }
    const { bars, data } = await loadMarketData(db);
    details.volRows = await storeVolatility(db, data, "1900-01-01");
    if (!body.skipTrackers) {
      const configs = await trackedConfigs(db);
      const res = await advanceTrackers(db, data, configs, "backfill");
      details.trackers = res.map((t) => ({ key: t.config.key, rows: t.rows.length, officialSignals: t.signals.length }));
      details.execFilled = await fillExecPrices(db, bars);
    }
    await db.from("job_execution_logs").update({ status: "success", finished_at: new Date().toISOString(), details }).eq("id", log!.id);
    return json({ status: "success", to, details });
  } catch (e) {
    await db.from("job_execution_logs").update({ status: "failed", finished_at: new Date().toISOString(), details, error: (e as Error).message }).eq("id", log!.id);
    return json({ status: "failed", error: (e as Error).message, details }, 500);
  }
});

export { addDays };
