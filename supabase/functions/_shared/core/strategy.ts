// Adaptive leverage rules between QLD (2x) and TQQQ (3x).
// General form: w_TQQQ = maxTqqq * clamp((highVol - RV) / (highVol - lowVol), 0, 1)
//  - Primary  RV15 Adaptive:     window 15, low .25, high .30, max 1.0  == MAX(0,MIN(1,(0.30-RV15)/0.05))
//  - Secondary RV20 Conservative: window 20, low .20, high .30, max 0.5 == MAX(0,MIN(0.5,(0.30-RV20)/0.20))

export type Frequency = "daily" | "weekly" | "monthly" | "quarterly";

export interface StrategyParams {
  window: number;       // RV lookback in trading days
  lowVol: number;       // at/below → max TQQQ weight (decimal, .25 = 25%)
  highVol: number;      // at/above → 0% TQQQ (exit threshold)
  maxTqqq: number;      // max TQQQ weight (0..1)
  band: number;         // no-trade band on TQQQ weight (decimal, .10 = 10pp)
  frequency: Frequency; // official rebalance check cadence
}

export type StrategyKey = "rv15_adaptive" | "rv20_conservative" | string;

export interface StrategyDef { key: StrategyKey; name: string; params: StrategyParams }

export const PRIMARY: StrategyDef = {
  key: "rv15_adaptive",
  name: "RV15 Adaptive Leverage",
  params: { window: 15, lowVol: 0.25, highVol: 0.30, maxTqqq: 1, band: 0.10, frequency: "monthly" },
};

export const CONSERVATIVE: StrategyDef = {
  key: "rv20_conservative",
  name: "RV20 Conservative",
  params: { window: 20, lowVol: 0.20, highVol: 0.30, maxTqqq: 0.5, band: 0, frequency: "monthly" },
};

export const DEFAULT_STRATEGIES = [PRIMARY, CONSERVATIVE];
export const ALLOWED_BANDS_CONSERVATIVE = [0, 0.05, 0.10, 0.15];

const EPS = 1e-9;
export const round9 = (x: number) => Math.round(x * 1e9) / 1e9;
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function targetTqqqWeight(rv: number, p: Pick<StrategyParams, "lowVol" | "highVol" | "maxTqqq">): number {
  if (!Number.isFinite(rv)) throw new Error("RV must be finite");
  const span = p.highVol - p.lowVol;
  const x = span <= EPS ? (rv < p.highVol ? 1 : 0) : (p.highVol - rv) / span;
  return round9(clamp(p.maxTqqq, 0, 1) * clamp(x, 0, 1));
}

export const QLD_LEVERAGE = 2;
export const TQQQ_LEVERAGE = 3;

/** Effective leverage on the Nasdaq-100 of a QLD/TQQQ mix (weights of the leveraged sleeve). */
export function effectiveLeverage(wTqqq: number, cashWeight = 0): number {
  const invested = 1 - cashWeight;
  return round9(invested * ((1 - wTqqq) * QLD_LEVERAGE + wTqqq * TQQQ_LEVERAGE));
}

/** True when |actual - target| strictly exceeds the band (10pp exact → no trade). */
export function exceedsBand(actual: number, target: number, band: number): boolean {
  return round9(Math.abs(actual - target)) > round9(band) + (band === 0 ? EPS : 0);
}

/** TQQQ weight after one period of returns with no trading. */
export function driftWeight(wTqqq: number, retTqqq: number, retQld: number): number {
  const t = wTqqq * (1 + retTqqq);
  const q = (1 - wTqqq) * (1 + retQld);
  const tot = t + q;
  return tot > 0 ? t / tot : wTqqq;
}

export function validateParams(p: StrategyParams): string[] {
  const e: string[] = [];
  if (!Number.isInteger(p.window) || p.window < 5 || p.window > 120) e.push("window must be an integer 5–120");
  if (!(p.highVol > 0 && p.highVol < 2)) e.push("highVol out of range");
  if (!(p.lowVol >= 0 && p.lowVol <= p.highVol)) e.push("lowVol must be ≤ highVol");
  if (!(p.maxTqqq >= 0 && p.maxTqqq <= 1)) e.push("maxTqqq must be 0–1");
  if (!(p.band >= 0 && p.band < 1)) e.push("band must be 0–1");
  if (!["daily", "weekly", "monthly", "quarterly"].includes(p.frequency)) e.push("bad frequency");
  return e;
}
