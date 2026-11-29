import { describe, expect, it } from "vitest";
import { runDaily, fromCsv, parseHoldings, type IO, type Signal, type Run } from "../jobs/lib.ts";
import type { Provider } from "../jobs/providers.ts";
import { isRebalanceDay, type Bar } from "../supabase/functions/_shared/core/index.ts";
import { syntheticMarket } from "./helpers.ts";

const { bars: allBars } = syntheticMarket(1500, 3, "2019-01-02");
// end the series on a month-end rebalance day so the monthly alert path runs
const lastReb = [...allBars.QQQ].reverse().find((b) => isRebalanceDay(b.date, "monthly"))!.date;
const cut = (b: Bar[]) => b.filter((x) => x.date <= lastReb);
const nowAfterClose = new Date(lastReb + "T23:30:00Z");

function memIO() {
  const files = new Map<string, string>(); const sent: string[] = [];
  const io: IO = { readText: async (p) => files.get(p) ?? null, writeText: async (p, t) => { files.set(p, t); }, send: async (t) => { sent.push(t); }, log: () => {} };
  return { io, files, sent };
}
const provider = (drop = 0, name = "fixture"): Provider => ({ name, fetch: async (s) => { const b = cut(allBars[s]); return drop ? b.slice(0, -drop) : b; } });
const failing: Provider = { name: "down", fetch: async () => { throw new Error("HTTP 503"); } };
const opts = { now: nowAfterClose, alertStrategies: ["rv15_adaptive"] };

describe("GitHub Actions daily job", () => {
  it("first run: writes prices, backfills signals, sends the monthly alert once", async () => {
    const { io, files, sent } = memIO();
    const run = await runDaily(io, { ...opts, providers: [provider()] });
    expect(run.status).toBe("success");
    expect(run.session_date).toBe(lastReb);
    expect(fromCsv(files.get("data/prices/QQQ.csv")!).at(-1)!.date).toBe(lastReb);
    const sigs = JSON.parse(files.get("data/signals.json")!) as Signal[];
    expect(sigs.some((s) => s.source === "backfill")).toBe(true);
    expect(sent.some((t) => t.includes("Monthly"))).toBe(true);
    const n = sent.length;
    // same session again → skipped, nothing re-sent
    const again = await runDaily(io, { ...opts, providers: [provider()] });
    expect(again.status).toBe("skipped");
    expect(sent.length).toBe(n);
    // forced rerun → still deduped, history unchanged
    await runDaily(io, { ...opts, providers: [provider()], force: true });
    expect(sent.length).toBe(n);
    expect((JSON.parse(files.get("data/signals.json")!) as Signal[]).length).toBe(sigs.length);
  });

  it("stale data: no signals, one alert, retry later succeeds", async () => {
    const { io, files, sent } = memIO();
    const r1 = await runDaily(io, { ...opts, providers: [provider(1)] });
    expect(r1.status).toBe("stale");
    expect(files.get("data/signals.json")).toBeUndefined();
    expect(sent.filter((t) => t.includes("אינם מעודכנים")).length).toBe(1);
    await runDaily(io, { ...opts, providers: [provider(1)] });
    expect(sent.filter((t) => t.includes("אינם מעודכנים")).length).toBe(1); // deduped
    const r3 = await runDaily(io, { ...opts, providers: [provider()] });
    expect(r3.status).toBe("success");
    const runs = JSON.parse(files.get("data/runs.json")!) as Run[];
    expect(runs[0].attempts).toBe(3);
  });

  it("falls back to the next provider", async () => {
    const { io } = memIO();
    const r = await runDaily(io, { ...opts, providers: [failing, provider(0, "backup")] });
    expect(r.status).toBe("success");
    expect((r.details.fetch as Record<string, { source: string }>).QQQ.source).toBe("backup");
  }, 20000);

  it("test mode sends a test message", async () => {
    const { io, sent } = memIO();
    expect((await runDaily(io, { ...opts, providers: [], test: true })).status).toBe("test");
    expect(sent[0]).toContain("בדיקה");
  });

  it("holdings parser", () => {
    expect(parseHoldings("QLD:300, TQQQ:400")).toEqual({ qld: 300, tqqq: 400 });
    expect(parseHoldings("")).toBeNull();
  });
});
