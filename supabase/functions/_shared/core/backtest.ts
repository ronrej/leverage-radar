// Event-driven daily backtest engine for QLD/TQQQ allocation rules.
// Timeline per day i:  [open i: execute orders decided at close i-1] → [close i: mark, compute RV with
// returns up to i, decide on official rebalance day] → order executes at open i+1.  No look-ahead:
// the decision at i only reads prices with index ≤ i; rebalance days come from the exchange calendar.
import { isRebalanceDay } from "./calendar.ts";
import { exceedsBand, effectiveLeverage, round9, targetTqqqWeight, type Frequency, type StrategyParams } from "./strategy.ts";
import { rvSeries, TRADING_DAYS } from "./volatility.ts";

export type Sym = "QQQ" | "QLD" | "TQQQ" | "SPY";
export const SYMBOLS: Sym[] = ["QQQ", "QLD", "TQQQ", "SPY"];

export interface Bar { date: string; open: number; high: number; low: number; close: number; adjClose: number; volume?: number; dividend?: number; split?: number }

export interface MarketData {
  dates: string[];
  open: Record<Sym, number[]>;  // split/dividend-adjusted open (open * adjClose/close)
  close: Record<Sym, number[]>; // adjusted close
}

/** Align bars by QQQ dates; missing values are NaN. Opens are adjusted with the same factor as closes. */
export function alignMarketData(bars: Partial<Record<Sym, Bar[]>>): MarketData {
  const base = bars.QQQ ?? [];
  const dates = base.map((b) => b.date);
  const idx = new Map(dates.map((d, i) => [d, i]));
  const mk = () => new Array<number>(dates.length).fill(NaN);
  const open = { QQQ: mk(), QLD: mk(), TQQQ: mk(), SPY: mk() } as Record<Sym, number[]>;
  const close = { QQQ: mk(), QLD: mk(), TQQQ: mk(), SPY: mk() } as Record<Sym, number[]>;
  for (const s of SYMBOLS) for (const b of bars[s] ?? []) {
    const i = idx.get(b.date); if (i === undefined) continue;
    const f = b.close > 0 ? b.adjClose / b.close : 1;
    close[s][i] = b.adjClose; open[s][i] = b.open * f;
  }
  return { dates, open, close };
}

export type WeightRule =
  | { kind: "vol"; params: StrategyParams }
  | { kind: "fixed"; wTqqq: number; frequency: Frequency; band: number };

export interface BacktestOptions {
  start?: string; end?: string;
  costBps?: number;   // per side, on traded notional
  taxRate?: number;   // on realized gains (loss carry-forward), deducted at sale
  initial?: number;
  rf?: number;        // annual risk-free for Sharpe/Sortino/Alpha
  rvCache?: Map<number, (number | null)[]>;
}

export interface Trade { decisionDate: string; execDate: string; fromW: number; toW: number; rv: number | null; notional: number; cost: number; tax: number; side: "BUY_TQQQ" | "SELL_TQQQ" | "INIT" }

export interface Metrics {
  start: string; end: string; years: number; finalValue: number; totalReturn: number;
  cagr: number; vol: number; sharpe: number; sortino: number; maxDrawdown: number; calmar: number;
  beta: number; alpha: number; turnover: number; tradesPerYear: number; trades: number;
  avgLeverage: number; afterTaxLiquidatedValue: number; afterTaxCagr: number;
}

export interface BacktestResult {
  label: string;
  dates: string[]; equity: number[]; wTqqq: number[]; target: number[]; leverage: number[]; rv: (number | null)[];
  trades: Trade[]; metrics: Metrics;
  annual: { year: number; ret: number }[];
  rolling12m: { date: string; ret: number }[];
}

const ok = (x: number) => Number.isFinite(x) && x > 0;

export function getRv(data: MarketData, window: number, cache?: Map<number, (number | null)[]>) {
  const c = cache?.get(window); if (c) return c;
  const s = rvSeries(data.close.QQQ, window); cache?.set(window, s); return s;
}

function rangeIdx(data: MarketData, start?: string, end?: string): [number, number] {
  let s = 0, e = data.dates.length - 1;
  if (start) while (s <= e && data.dates[s] < start) s++;
  if (end) while (e >= s && data.dates[e] > end) e--;
  return [s, e];
}

export function runBacktest(data: MarketData, rule: WeightRule, opts: BacktestOptions = {}, label = "Strategy"): BacktestResult {
  const cost = (opts.costBps ?? 0) / 1e4, taxRate = opts.taxRate ?? 0, initial = opts.initial ?? 100_000;
  const freq = rule.kind === "vol" ? rule.params.frequency : rule.frequency;
  const band = rule.kind === "vol" ? rule.params.band : rule.band;
  const rv = rule.kind === "vol" ? getRv(data, rule.params.window, opts.rvCache) : data.dates.map(() => null);
  const targetAt = (i: number): number | null => {
    if (rule.kind === "fixed") return rule.wTqqq;
    const v = rv[i]; return v == null ? null : targetTqqqWeight(v, rule.params);
  };
  const { open, close, dates } = data;
  let [s, e] = rangeIdx(data, opts.start, opts.end);
  while (s <= e && !(ok(close.QLD[s]) && ok(close.TQQQ[s]) && targetAt(s) != null)) s++;
  if (s >= e) throw new Error("Not enough overlapping data for the selected period");

  let qU = 0, tU = 0, cash = 0, avgQ = 0, avgT = 0, lossCarry = 0;
  const trades: Trade[] = [];
  const out = { dates: [] as string[], equity: [] as number[], wTqqq: [] as number[], target: [] as number[], leverage: [] as number[], rv: [] as (number | null)[] };

  const execute = (tw: number, pQ: number, pT: number, decisionDate: string, execDate: string, rvAt: number | null, init: boolean) => {
    const V = qU * pQ + tU * pT + cash;
    const fromW = qU + tU > 0 ? (tU * pT) / (qU * pQ + tU * pT) : 0;
    let net = V, nQ = qU, nT = tU, c = 0, tax = 0, gainTotal = 0;
    for (let k = 0; k < 5; k++) {
      nT = (net * tw) / pT; nQ = (net * (1 - tw)) / pQ;
      const traded = Math.abs(nT - tU) * pT + Math.abs(nQ - qU) * pQ;
      c = traded * cost;
      gainTotal = (nT < tU ? (tU - nT) * (pT - avgT) : 0) + (nQ < qU ? (qU - nQ) * (pQ - avgQ) : 0);
      tax = taxRate > 0 ? Math.max(0, gainTotal + lossCarry) * taxRate : 0;
      net = V - c - tax;
    }
    if (taxRate > 0) lossCarry = Math.min(0, gainTotal + lossCarry);
    if (nT > tU) avgT = (tU * avgT + (nT - tU) * pT) / nT;
    if (nQ > qU) avgQ = (qU * avgQ + (nQ - qU) * pQ) / nQ;
    const notional = (Math.abs(nT - tU) * pT + Math.abs(nQ - qU) * pQ) / 2;
    qU = nQ; tU = nT; cash = 0;
    trades.push({ decisionDate, execDate, fromW: round9(fromW), toW: tw, rv: rvAt, notional: init ? V : notional, cost: c, tax, side: init ? "INIT" : tw > fromW ? "BUY_TQQQ" : "SELL_TQQQ" });
  };

  // initial allocation at close of day s
  cash = initial;
  const t0 = targetAt(s)!;
  execute(t0, close.QLD[s], close.TQQQ[s], dates[s], dates[s], rv[s], true);
  let pending: { tw: number; decision: string; rv: number | null } | null = null;

  for (let i = s; i <= e; i++) {
    if (i > s && pending) {
      const pQ = ok(open.QLD[i]) ? open.QLD[i] : close.QLD[i - 1];
      const pT = ok(open.TQQQ[i]) ? open.TQQQ[i] : close.TQQQ[i - 1];
      execute(pending.tw, pQ, pT, pending.decision, dates[i], pending.rv, false);
      pending = null;
    }
    // carry forward missing closes (holiday mismatch) so equity stays defined
    const cQ = ok(close.QLD[i]) ? close.QLD[i] : close.QLD[i - 1];
    const cT = ok(close.TQQQ[i]) ? close.TQQQ[i] : close.TQQQ[i - 1];
    const inv = qU * cQ + tU * cT;
    const w = inv > 0 ? (tU * cT) / inv : 0;
    const tgt = targetAt(i);
    out.dates.push(dates[i]); out.equity.push(inv + cash); out.wTqqq.push(w);
    out.target.push(tgt ?? NaN); out.leverage.push(effectiveLeverage(w)); out.rv.push(rv[i]);
    if (i > s && i < e && tgt != null && isRebalanceDay(dates[i], freq) && exceedsBand(w, tgt, band)) {
      pending = { tw: tgt, decision: dates[i], rv: rv[i] };
    }
  }

  const lastQ = close.QLD[e], lastT = close.TQQQ[e];
  const unreal = qU * (lastQ - avgQ) + tU * (lastT - avgT);
  const liqTax = taxRate > 0 ? Math.max(0, unreal + lossCarry) * taxRate : 0;
  const bench = benchReturns(data, s, e);
  const metrics = computeMetrics(out.dates, out.equity, bench, opts.rf ?? 0, trades, out.leverage, liqTax, initial);
  return { label, ...out, trades, metrics, annual: annualReturns(out.dates, out.equity), rolling12m: rolling(out.dates, out.equity, 252) };
}

/** Buy & hold of a single symbol from the same start/end (optional liquidation tax). */
export function runBuyHold(data: MarketData, sym: Sym, opts: BacktestOptions = {}, alignTo?: { start: string; end: string }): BacktestResult {
  const [s0, e] = rangeIdx(data, alignTo?.start ?? opts.start, alignTo?.end ?? opts.end);
  let s = s0; while (s <= e && !ok(data.close[sym][s])) s++;
  const initial = opts.initial ?? 100_000, c = (opts.costBps ?? 0) / 1e4;
  const units = (initial * (1 - c)) / data.close[sym][s];
  const dates: string[] = [], equity: number[] = [];
  let last = data.close[sym][s];
  for (let i = s; i <= e; i++) { if (ok(data.close[sym][i])) last = data.close[sym][i]; dates.push(data.dates[i]); equity.push(units * last); }
  const gain = equity[equity.length - 1] - initial;
  const liqTax = Math.max(0, gain) * (opts.taxRate ?? 0);
  const lev = sym === "QLD" ? 2 : sym === "TQQQ" ? 3 : 1;
  const trades: Trade[] = [{ decisionDate: dates[0], execDate: dates[0], fromW: 0, toW: 0, rv: null, notional: initial, cost: initial * c, tax: 0, side: "INIT" }];
  const metrics = computeMetrics(dates, equity, benchReturns(data, s, e), opts.rf ?? 0, trades, dates.map(() => lev), liqTax, initial);
  return { label: `${sym} Buy & Hold`, dates, equity, wTqqq: [], target: [], leverage: [], rv: [], trades, metrics,
    annual: annualReturns(dates, equity), rolling12m: rolling(dates, equity, 252) };
}

function benchReturns(data: MarketData, s: number, e: number): number[] {
  const r: number[] = [];
  for (let i = s + 1; i <= e; i++) { const a = data.close.QQQ[i - 1], b = data.close.QQQ[i]; r.push(ok(a) && ok(b) ? b / a - 1 : 0); }
  return r;
}

const mean = (x: number[]) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : 0);
const std = (x: number[]) => { const m = mean(x); return x.length > 1 ? Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / (x.length - 1)) : 0; };
const yearsBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / (365.25 * 864e5);

export function computeMetrics(dates: string[], equity: number[], bench: number[], rf: number, trades: Trade[], leverage: number[], liqTax: number, initial: number): Metrics {
  const r = equity.slice(1).map((v, i) => v / equity[i] - 1);
  const years = Math.max(yearsBetween(dates[0], dates[dates.length - 1]), 1 / 365);
  const finalValue = equity[equity.length - 1];
  const cagr = (finalValue / initial) ** (1 / years) - 1;
  const rfd = rf / TRADING_DAYS;
  const ex = r.map((x) => x - rfd);
  const vol = std(r) * Math.sqrt(TRADING_DAYS);
  const sharpe = std(r) > 0 ? (mean(ex) / std(r)) * Math.sqrt(TRADING_DAYS) : 0;
  const dd = Math.sqrt(mean(ex.map((x) => Math.min(0, x) ** 2)));
  const sortino = dd > 0 ? (mean(ex) / dd) * Math.sqrt(TRADING_DAYS) : 0;
  let peak = -Infinity, mdd = 0;
  for (const v of equity) { peak = Math.max(peak, v); mdd = Math.min(mdd, v / peak - 1); }
  const n = Math.min(r.length, bench.length);
  const rb = bench.slice(0, n), rs = r.slice(0, n), mb = mean(rb), ms = mean(rs);
  let cov = 0, vb = 0; for (let i = 0; i < n; i++) { cov += (rs[i] - ms) * (rb[i] - mb); vb += (rb[i] - mb) ** 2; }
  const beta = vb > 0 ? cov / vb : 0;
  const alpha = (ms - rfd - beta * (mb - rfd)) * TRADING_DAYS;
  const real = trades.filter((t) => t.side !== "INIT");
  const turnover = real.reduce((a, t) => a + t.notional, 0) / mean(equity) / years;
  const afterTaxLiquidatedValue = finalValue - liqTax;
  return {
    start: dates[0], end: dates[dates.length - 1], years, finalValue, totalReturn: finalValue / initial - 1,
    cagr, vol, sharpe, sortino, maxDrawdown: mdd, calmar: mdd < 0 ? cagr / -mdd : 0, beta, alpha, turnover,
    tradesPerYear: real.length / years, trades: real.length, avgLeverage: leverage.length ? mean(leverage) : 0,
    afterTaxLiquidatedValue, afterTaxCagr: (Math.max(afterTaxLiquidatedValue, 1e-9) / initial) ** (1 / years) - 1,
  };
}

export function annualReturns(dates: string[], equity: number[]) {
  const res: { year: number; ret: number }[] = [];
  let prev = equity[0], curY = +dates[0].slice(0, 4);
  for (let i = 1; i < dates.length; i++) {
    const y = +dates[i].slice(0, 4);
    if (y !== curY) { res.push({ year: curY, ret: equity[i - 1] / prev - 1 }); prev = equity[i - 1]; curY = y; }
  }
  res.push({ year: curY, ret: equity[equity.length - 1] / prev - 1 });
  return res;
}
export function rolling(dates: string[], equity: number[], w: number) {
  const out: { date: string; ret: number }[] = [];
  for (let i = w; i < equity.length; i++) out.push({ date: dates[i], ret: equity[i] / equity[i - w] - 1 });
  return out;
}

// ---------------- benchmarks ----------------
export function runBenchmarks(data: MarketData, strat: BacktestResult, opts: BacktestOptions) {
  const range = { start: strat.metrics.start, end: strat.metrics.end };
  const o = { ...opts, ...range };
  const fixed = (w: number, label: string) => runBacktest(data, { kind: "fixed", wTqqq: w, frequency: "monthly", band: 0 }, o, label);
  const avgW = Math.min(1, Math.max(0, strat.metrics.avgLeverage - 2));
  const list = [
    fixed(0, "100% QLD"), fixed(1, "100% TQQQ"), fixed(0.07, "93% QLD / 7% TQQQ"),
    fixed(0.2, "80% QLD / 20% TQQQ"), fixed(0.5, "50% QLD / 50% TQQQ"),
    fixed(avgW, `Passive same exposure (${(avgW * 100).toFixed(1)}% TQQQ)`),
    runBuyHold(data, "QQQ", o, range),
  ];
  if (data.close.SPY.some(ok)) list.push(runBuyHold(data, "SPY", o, range));
  return list;
}

// ---------------- optimization ----------------
export interface GridSpec { windows: number[]; lowVols: number[]; highVols: number[]; maxTqqqs: number[]; bands: number[]; frequency: Frequency }
export type Objective = "sharpe" | "cagr" | "calmar" | "sortino";
export interface GridRow { params: StrategyParams; train: Metrics; test: Metrics | null }

export function gridCombos(g: GridSpec): StrategyParams[] {
  const out: StrategyParams[] = [];
  for (const window of g.windows) for (const lowVol of g.lowVols) for (const highVol of g.highVols)
    for (const maxTqqq of g.maxTqqqs) for (const band of g.bands)
      if (lowVol <= highVol) out.push({ window, lowVol, highVol, maxTqqq, band, frequency: g.frequency });
  return out;
}

export function gridSearch(data: MarketData, g: GridSpec, train: { start: string; end: string }, test: { start: string; end: string } | null, opts: BacktestOptions, objective: Objective): GridRow[] {
  const cache = opts.rvCache ?? new Map();
  const rows = gridCombos(g).map((p) => {
    const tr = runBacktest(data, { kind: "vol", params: p }, { ...opts, ...train, rvCache: cache }).metrics;
    const te = test ? runBacktest(data, { kind: "vol", params: p }, { ...opts, ...test, rvCache: cache }).metrics : null;
    return { params: p, train: tr, test: te };
  });
  return rows.sort((a, b) => b.train[objective] - a.train[objective]);
}

export interface WalkForwardFold { trainStart: string; trainEnd: string; testStart: string; testEnd: string; chosen: StrategyParams; train: Metrics; test: Metrics }
export interface WalkForwardResult { folds: WalkForwardFold[]; dates: string[]; equity: number[]; metrics: Metrics }

export function walkForward(data: MarketData, g: GridSpec, trainYears: number, testYears: number, opts: BacktestOptions, objective: Objective, firstStart?: string): WalkForwardResult {
  const cache = opts.rvCache ?? new Map();
  const firstValid = data.dates.find((d, i) => ok(data.close.TQQQ[i]) && d >= (firstStart ?? ""))!;
  const lastDate = data.dates[data.dates.length - 1];
  const folds: WalkForwardFold[] = [];
  const dates: string[] = [], equity: number[] = [];
  let y0 = +firstValid.slice(0, 4) + 1; // first full calendar year
  const initial = opts.initial ?? 100_000;
  let value = initial;
  const tradesAll: Trade[] = [], levAll: number[] = [];
  while (true) {
    const trainStart = `${y0}-01-01`, trainEnd = `${y0 + trainYears - 1}-12-31`;
    const testStart = `${y0 + trainYears}-01-01`, testEnd0 = `${y0 + trainYears + testYears - 1}-12-31`;
    if (testStart > lastDate) break;
    const testEnd = testEnd0 > lastDate ? lastDate : testEnd0;
    const rows = gridSearch(data, g, { start: trainStart, end: trainEnd }, null, { ...opts, rvCache: cache }, objective);
    const best = rows[0];
    const te = runBacktest(data, { kind: "vol", params: best.params }, { ...opts, start: testStart, end: testEnd, initial: value, rvCache: cache });
    folds.push({ trainStart, trainEnd, testStart: te.metrics.start, testEnd: te.metrics.end, chosen: best.params, train: best.train, test: te.metrics });
    te.dates.forEach((d, i) => { if (!dates.length || d > dates[dates.length - 1]) { dates.push(d); equity.push(te.equity[i]); levAll.push(te.leverage[i]); } });
    tradesAll.push(...te.trades.filter((t) => t.side !== "INIT"));
    value = te.equity[te.equity.length - 1];
    y0 += testYears;
  }
  if (!folds.length) throw new Error("Not enough history for walk-forward with these settings");
  const s = data.dates.indexOf(dates[0]), e = data.dates.indexOf(dates[dates.length - 1]);
  const metrics = computeMetrics(dates, equity, benchReturns(data, s, e), opts.rf ?? 0, tradesAll, levAll, 0, initial);
  return { folds, dates, equity, metrics };
}

export function overfitWarnings(rows: GridRow[], g: GridSpec, objective: Objective): string[] {
  const w: string[] = [];
  const n = rows.length;
  if (n >= 50) w.push(`נבדקו ${n} קומבינציות — הסיכוי שהתוצאה הטובה ביותר היא מזל גבוה (Multiple Testing).`);
  const best = rows[0];
  if (!best) return w;
  if (best.test) {
    const tr = best.train[objective], te = best.test[objective];
    if (tr > 0 && te < tr * 0.5) w.push(`ירידה חדה מחוץ למדגם: ${objective} באימון ${tr.toFixed(2)} מול ${te.toFixed(2)} בבדיקה.`);
  } else w.push("לא הוגדרה תקופת בדיקה — כל התוצאות הן In-Sample.");
  const edge = (v: number, arr: number[]) => arr.length > 1 && (v === Math.min(...arr) || v === Math.max(...arr));
  if (edge(best.params.window, g.windows) || edge(best.params.highVol, g.highVols) || edge(best.params.lowVol, g.lowVols))
    w.push("הפרמטר האופטימלי נמצא בקצה הרשת — ייתכן שהאופטימום האמיתי מחוץ לטווח שנבדק.");
  if (best.train.trades < 10) w.push(`רק ${best.train.trades} פעולות בתקופת האימון — מדגם סטטיסטי קטן.`);
  if (best.train.years < 5) w.push("תקופת אימון קצרה מ־5 שנים — לא מכסה מספיק משטרי שוק.");
  return w;
}
