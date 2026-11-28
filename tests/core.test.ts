import { describe, expect, it } from "vitest";
import {
  logReturns, realizedVol, rvSeries, targetTqqqWeight, PRIMARY, CONSERVATIVE, exceedsBand, effectiveLeverage,
  isTradingDay, isEarlyClose, lastTradingDayOfMonth, isRebalanceDay, nextRebalanceDate, expectedLatestSession, nyClock,
  evaluate, detectMarketEvents, eventKey, formatRebalanceAlert, dragQld, dragTqqq, extraDrag, realizedDrag,
  computeRebalance, runBacktest, runBuyHold, runBenchmarks, gridSearch, walkForward, overfitWarnings, validateBars, driftWeight,
  type StrategyParams, type MarketData,
} from "../supabase/functions/_shared/core/index.ts";
import { syntheticMarket } from "./helpers.ts";

describe("volatility formulas", () => {
  it("log returns", () => {
    const r = logReturns([100, 110, 99]);
    expect(r[0]).toBeNaN();
    expect(r[1]).toBeCloseTo(Math.log(1.1), 12);
    expect(r[2]).toBeCloseTo(Math.log(0.9), 12);
  });
  it("RMS, no mean subtraction, 252/N annualization", () => {
    // constant +1% daily returns → stdev would be 0, RMS must not be
    const closes = Array.from({ length: 21 }, (_, i) => 100 * 1.01 ** i);
    const rv = realizedVol(logReturns(closes), 20, 20)!;
    expect(rv).toBeCloseTo(Math.sqrt(252) * Math.log(1.01), 10);
  });
  it("hand computed RV5", () => {
    const c = [100, 101, 99, 102, 100, 103];
    const r = logReturns(c);
    const exp = Math.sqrt((252 / 5) * r.slice(1).reduce((a, x) => a + x * x, 0));
    expect(realizedVol(r, 5, 5)).toBeCloseTo(exp, 12);
  });
  it("rolling series equals direct computation for all windows", () => {
    const { data } = syntheticMarket(300);
    const r = logReturns(data.close.QQQ);
    for (const n of [5, 10, 15, 20, 30, 60]) {
      const s = rvSeries(data.close.QQQ, n);
      expect(s[n - 1]).toBeNull();
      for (const i of [n, n + 7, 299]) expect(s[i]!).toBeCloseTo(realizedVol(r, i, n)!, 10);
    }
  });
  it("missing data → null, no fabricated value", () => {
    const c = [100, 101, NaN, 102, 103, 104, 105, 106];
    expect(realizedVol(logReturns(c), 4, 3)).toBeNull();
    expect(rvSeries(c, 3)[4]).toBeNull();
    expect(rvSeries(c, 3)[6]).not.toBeNull();
  });
});

describe("strategy boundaries", () => {
  const P = PRIMARY.params, C = CONSERVATIVE.params;
  it.each([[0.10, 1], [0.25, 1], [0.26, 0.8], [0.27, 0.6], [0.28, 0.4], [0.29, 0.2], [0.30, 0], [0.45, 0]])("RV15 %f → TQQQ %f", (rv, w) => {
    expect(targetTqqqWeight(rv, P)).toBe(w);
  });
  it.each([[0.15, 0.5], [0.20, 0.5], [0.22, 0.4], [0.24, 0.3], [0.26, 0.2], [0.28, 0.1], [0.30, 0], [0.5, 0]])("RV20 %f → TQQQ %f", (rv, w) => {
    expect(targetTqqqWeight(rv, C)).toBe(w);
  });
  it("matches the literal spec formulas on a dense grid", () => {
    for (let rv = 0; rv <= 0.5; rv += 0.0007) {
      expect(targetTqqqWeight(rv, P)).toBeCloseTo(Math.max(0, Math.min(1, (0.30 - rv) / 0.05)), 8);
      expect(targetTqqqWeight(rv, C)).toBeCloseTo(Math.max(0, Math.min(0.5, (0.30 - rv) / 0.20)), 8);
    }
  });
  it("effective leverage", () => {
    expect(effectiveLeverage(0)).toBe(2); expect(effectiveLeverage(1)).toBe(3); expect(effectiveLeverage(0.4)).toBe(2.4);
  });
  it("drift", () => {
    expect(driftWeight(0.5, 0.1, 0)).toBeCloseTo(0.55 / 1.05, 12);
  });
});

describe("no-trade band", () => {
  it("strictly greater than band", () => {
    expect(exceedsBand(0.5, 0.4, 0.10)).toBe(false); // exactly 10pp (with fp noise)
    expect(exceedsBand(0.7, 0.4, 0.10)).toBe(true);
    expect(exceedsBand(0.401, 0.3, 0.10)).toBe(true);
    expect(exceedsBand(0.3, 0.4, 0.10)).toBe(false);
  });
  it("zero band trades on any difference but not on fp noise", () => {
    expect(exceedsBand(0.3, 0.3 + 1e-12, 0)).toBe(false);
    expect(exceedsBand(0.3, 0.31, 0)).toBe(true);
  });
});

describe("NYSE calendar & rebalance dates", () => {
  it("holidays", () => {
    for (const d of ["2024-01-01", "2024-01-15", "2024-03-29", "2024-06-19", "2024-07-04", "2024-11-28", "2024-12-25", "2026-07-03", "2025-01-09", "2022-12-26", "2021-12-24"]) expect(isTradingDay(d), d).toBe(false);
    for (const d of ["2022-01-03", "2021-12-31", "2024-03-28", "2026-11-27", "2021-06-18"]) expect(isTradingDay(d), d).toBe(true);
  });
  it("early closes", () => {
    expect(isEarlyClose("2024-07-03")).toBe(true);
    expect(isEarlyClose("2024-11-29")).toBe(true);
    expect(isEarlyClose("2024-12-24")).toBe(true);
    expect(isEarlyClose("2026-11-27")).toBe(true);
    expect(isEarlyClose("2024-12-23")).toBe(false);
  });
  it("last trading day of month", () => {
    expect(lastTradingDayOfMonth(2024, 3)).toBe("2024-03-28"); // Good Friday 29th
    expect(lastTradingDayOfMonth(2023, 12)).toBe("2023-12-29");
    expect(lastTradingDayOfMonth(2025, 5)).toBe("2025-05-30");
    expect(lastTradingDayOfMonth(2026, 11)).toBe("2026-11-30");
    expect(lastTradingDayOfMonth(2025, 8)).toBe("2025-08-29");
  });
  it("rebalance cadence", () => {
    expect(isRebalanceDay("2024-03-28", "monthly")).toBe(true);
    expect(isRebalanceDay("2024-03-27", "monthly")).toBe(false);
    expect(isRebalanceDay("2024-03-28", "quarterly")).toBe(true);
    expect(isRebalanceDay("2024-04-30", "quarterly")).toBe(false);
    expect(isRebalanceDay("2024-03-28", "weekly")).toBe(true); // Good Friday ends the week on Thursday
    expect(nextRebalanceDate("2026-11-29", "monthly")).toBe("2026-11-30");
    expect(nextRebalanceDate("2026-12-01", "monthly")).toBe("2026-12-31");
  });
  it("NY clock with DST and expected session", () => {
    expect(nyClock(new Date("2024-07-01T20:30:00Z"))).toEqual({ date: "2024-07-01", minutes: 16 * 60 + 30 }); // EDT
    expect(nyClock(new Date("2024-12-02T21:30:00Z"))).toEqual({ date: "2024-12-02", minutes: 16 * 60 + 30 }); // EST
    expect(expectedLatestSession(new Date("2024-12-02T21:30:00Z"), 60)).toBe("2024-11-29"); // before ready
    expect(expectedLatestSession(new Date("2024-12-02T22:30:00Z"), 60)).toBe("2024-12-02");
    expect(expectedLatestSession(new Date("2024-11-29T19:05:00Z"), 60)).toBe("2024-11-29"); // early close 13:00 ET
    expect(expectedLatestSession(new Date("2024-12-01T12:00:00Z"), 60)).toBe("2024-11-29"); // Sunday
  });
});

describe("signal evaluation", () => {
  const P = PRIMARY.params;
  it("official rebalance on rebalance day when out of band", () => {
    const e = evaluate({ rv: 0.28, actual: 0.7, params: P, isRebalanceDay: true });
    expect(e.status).toBe("MONTHLY_REBALANCE"); expect(e.kind).toBe("official"); expect(e.direction).toBe("reduce"); expect(e.target).toBe(0.4);
  });
  it("hold on rebalance day inside band", () => {
    const e = evaluate({ rv: 0.28, actual: 0.5, params: P, isRebalanceDay: true });
    expect(e.status).toBe("HOLD"); expect(e.kind).toBe("none");
  });
  it("early warning mid-month", () => {
    expect(evaluate({ rv: 0.31, actual: 1, params: P, isRebalanceDay: false })).toMatchObject({ status: "REDUCE_LEVERAGE", kind: "early_warning" });
    expect(evaluate({ rv: 0.15, actual: 0.2, params: P, isRebalanceDay: false })).toMatchObject({ status: "INCREASE_LEVERAGE", kind: "early_warning" });
  });
  it("alert format", () => {
    const t = formatRebalanceAlert({ rvLabel: "RV15", rv: 0.28, targetTqqq: 0.4, currentTqqq: 0.7, date: "2026-11-30", reason: "Elevated realized volatility." });
    expect(t).toContain("QLD: 60%"); expect(t).toContain("TQQQ: 40%"); expect(t).toContain("by approximately 30 percentage points");
  });
});

describe("alert events & dedupe", () => {
  it("crossings and spikes", () => {
    const ev = detectMarketEvents(
      { date: "2026-11-27", rv5: 0.6, rv15: 0.31, rv20: 0.29, rv60: 0.2, ret: -0.05 },
      { date: "2026-11-26", rv5: 0.2, rv15: 0.24, rv20: 0.22, rv60: 0.2, ret: 0 },
      [{ strategyKey: "rv15_adaptive", today: 0, prev: 1 }],
    );
    const types = ev.map((e) => e.type).sort();
    expect(types).toEqual(["rv15_cross_25", "rv15_cross_30", "target_shift", "vol_spike"]);
    expect(ev.every((e) => e.early)).toBe(true);
  });
  it("unique deterministic keys", () => {
    expect(eventKey("rebalance_day", "2026-11-30", "rv15_adaptive:v1")).toBe(eventKey("rebalance_day", "2026-11-30", "rv15_adaptive:v1"));
    const ev = detectMarketEvents({ date: "d", rv5: 0.6, rv15: 0.31, rv20: 0.29, rv60: 0.2, ret: 0 }, { date: "p", rv5: 0.2, rv15: 0.24, rv20: 0.2, rv60: 0.2, ret: 0 });
    expect(new Set(ev.map((e) => e.key)).size).toBe(ev.length);
  });
  it("no events without previous day", () => {
    expect(detectMarketEvents({ date: "d", rv5: 0.1, rv15: 0.31, rv20: 0.2, rv60: 0.2, ret: 0 }, null)).toEqual([]);
  });
});

describe("drag", () => {
  it("theoretical", () => {
    expect(dragQld(0.2)).toBeCloseTo(0.04, 12); expect(dragTqqq(0.2)).toBeCloseTo(0.12, 12); expect(extraDrag(0.2)).toBeCloseTo(0.08, 12);
  });
  it("realized drag is zero for perfect log-leverage tracking", () => {
    const u = [100, 102, 99, 101], f = u.map((x) => (x / 100) ** 2 * 50);
    expect(realizedDrag(u, f, 2, 1, 3)).toBeCloseTo(0, 10);
  });
});

describe("portfolio calculator & tax", () => {
  const base = { qldUnits: 100, tqqqUnits: 100, cash: 0, qldPrice: 100, tqqqPrice: 100, qldCostBasis: 8000, tqqqCostBasis: 5000,
    taxRate: 0.25, commissionPerTrade: 1, commissionBps: 0, band: 0.1, deployCash: false, wholeUnits: false };
  it("no action inside band", () => {
    const r = computeRebalance({ ...base, targetTqqq: 0.45 });
    expect(r.needsAction).toBe(false); expect(r.trades.every((t) => t.side === "NONE")).toBe(true);
  });
  it("sell TQQQ, tax on realized gain with average cost", () => {
    const r = computeRebalance({ ...base, targetTqqq: 0.2 });
    expect(r.needsAction).toBe(true);
    const t = r.trades.find((x) => x.symbol === "TQQQ")!;
    expect(t.side).toBe("SELL");
    expect(t.units).toBeCloseTo(60, 0);
    expect(t.realizedGain).toBeCloseTo(t.units * (100 - 50), 6);
    expect(r.estTax).toBeCloseTo(r.realizedGain * 0.25, 6);
    expect(r.after.tqqqWeightInvested).toBeCloseTo(0.2, 2);
  });
  it("losses produce no tax", () => {
    const r = computeRebalance({ ...base, tqqqCostBasis: 15000, targetTqqq: 0 });
    expect(r.realizedGain).toBeLessThan(0); expect(r.estTax).toBe(0);
  });
});

describe("data validation", () => {
  it("stale data blocks signals", () => {
    const { bars } = syntheticMarket(80);
    const last = bars.QQQ[bars.QQQ.length - 1].date;
    expect(validateBars(bars.QQQ, last).ok).toBe(true);
    const chk = validateBars(bars.QQQ.slice(0, -1), last);
    expect(chk.ok).toBe(false); expect(chk.stale).toBe(true);
  });
  it("gaps detected", () => {
    const { bars } = syntheticMarket(80);
    const b = [...bars.QQQ]; b.splice(70, 1);
    expect(validateBars(b, b[b.length - 1].date).issues.some((x) => x.includes("missing"))).toBe(true);
  });
});

describe("backtest engine", () => {
  const { data } = syntheticMarket(1500);
  const P: StrategyParams = PRIMARY.params;
  it("runs, trades only on month-end decisions, executes next session", () => {
    const r = runBacktest(data, { kind: "vol", params: P }, { costBps: 5 });
    const real = r.trades.filter((t) => t.side !== "INIT");
    expect(real.length).toBeGreaterThan(3);
    for (const t of real) { expect(isRebalanceDay(t.decisionDate, "monthly")).toBe(true); expect(t.execDate > t.decisionDate).toBe(true); }
    expect(r.metrics.finalValue).toBeGreaterThan(0);
    expect(r.metrics.maxDrawdown).toBeLessThanOrEqual(0);
  });
  it("fixed 100% QLD with zero cost equals QLD buy & hold", () => {
    const a = runBacktest(data, { kind: "fixed", wTqqq: 0, frequency: "monthly", band: 0 }, {});
    const b = runBuyHold(data, "QLD", {}, { start: a.metrics.start, end: a.metrics.end });
    expect(a.metrics.finalValue).toBeCloseTo(b.metrics.finalValue, 4);
  });
  it("costs and taxes reduce results; after-tax reported separately", () => {
    const a = runBacktest(data, { kind: "vol", params: P }, {});
    const b = runBacktest(data, { kind: "vol", params: P }, { costBps: 10, taxRate: 0.25 });
    expect(b.metrics.finalValue).toBeLessThan(a.metrics.finalValue);
    expect(b.metrics.afterTaxLiquidatedValue).toBeLessThanOrEqual(b.metrics.finalValue);
  });
  it("NO LOOK-AHEAD: altering future prices never changes past decisions/equity", () => {
    const base = runBacktest(data, { kind: "vol", params: P }, {});
    const k = 900;
    const mut: MarketData = JSON.parse(JSON.stringify(data));
    for (const s of ["QQQ", "QLD", "TQQQ"] as const) for (let i = k + 1; i < mut.dates.length; i++) { mut.close[s][i] *= 1.5 + Math.sin(i); mut.open[s][i] *= 1.5 + Math.sin(i); }
    const alt = runBacktest(mut, { kind: "vol", params: P }, {});
    const cut = base.dates.indexOf(data.dates[k]);
    expect(alt.equity.slice(0, cut + 1)).toEqual(base.equity.slice(0, cut + 1));
    const before = (r: typeof base) => r.trades.filter((t) => t.decisionDate <= data.dates[k]).map((t) => [t.decisionDate, t.toW]);
    expect(before(alt)).toEqual(before(base));
  });
  it("benchmarks include passive same-exposure portfolio", () => {
    const r = runBacktest(data, { kind: "vol", params: P }, {});
    const b = runBenchmarks(data, r, {});
    expect(b.map((x) => x.label)).toEqual(expect.arrayContaining(["100% QLD", "100% TQQQ", "QQQ Buy & Hold", "SPY Buy & Hold"]));
    expect(b.find((x) => x.label.startsWith("Passive"))!.metrics.start).toBe(r.metrics.start);
  });
  it("grid search separates train/test and walk-forward chains out-of-sample folds", () => {
    const g = { windows: [10, 15, 20], lowVols: [0.2, 0.25], highVols: [0.3, 0.35], maxTqqqs: [1], bands: [0.1], frequency: "monthly" as const };
    const rows = gridSearch(data, g, { start: "2015-03-01", end: "2018-12-31" }, { start: "2019-01-01", end: "2020-12-31" }, {}, "sharpe");
    expect(rows.length).toBe(12);
    expect(rows[0].train.end <= "2018-12-31").toBe(true);
    expect(rows[0].test!.start >= "2019-01-01").toBe(true);
    expect(overfitWarnings(rows, g, "sharpe").length).toBeGreaterThan(0);
    const wf = walkForward(data, g, 2, 1, {}, "sharpe");
    expect(wf.folds.length).toBeGreaterThan(1);
    for (const f of wf.folds) expect(f.trainEnd < f.testStart).toBe(true);
  });
});

import { trackStrategy, getRv } from "../supabase/functions/_shared/core/index.ts";
describe("live tracker", () => {
  const { data } = syntheticMarket(1500);
  const P = PRIMARY.params;
  it("official signals match backtest decisions (same logic live & backtest)", () => {
    const bt = runBacktest(data, { kind: "vol", params: P }, {});
    const rows = trackStrategy(data, getRv(data, P.window), P, null, bt.metrics.start);
    const live = rows.filter((r) => r.kind === "official" && r.date < bt.metrics.end).map((r) => r.date);
    const btd = bt.trades.filter((t) => t.side !== "INIT").map((t) => t.decisionDate);
    expect(live).toEqual(btd);
  });
  it("incremental resume equals full run", () => {
    const rv = getRv(data, P.window);
    const full = trackStrategy(data, rv, P, null);
    const k = 700;
    const part1 = full.slice(0, k);
    const last = part1[part1.length - 1];
    const part2 = trackStrategy(data, rv, P, { date: last.date, modelW: last.modelW, pending: last.pending });
    expect(part2.map((r) => [r.date, r.status, r.modelW])).toEqual(full.slice(k).map((r) => [r.date, r.status, r.modelW]));
  });
});

describe("early warning threshold", () => {
  it("zero-band strategy: no early warning on small drift, official still trades", () => {
    const C = CONSERVATIVE.params;
    expect(evaluate({ rv: 0.15, actual: 0.52, params: C, isRebalanceDay: false }).status).toBe("HOLD");
    expect(evaluate({ rv: 0.15, actual: 0.52, params: C, isRebalanceDay: true }).status).toBe("MONTHLY_REBALANCE");
    expect(evaluate({ rv: 0.15, actual: 0.40, params: C, isRebalanceDay: false }).status).toBe("INCREASE_LEVERAGE");
  });
});
