// Realized volatility — Root Mean Square of daily log returns (NO mean subtraction),
// annualized with 252 trading days, matching the original backtest.
//   r(t)  = ln(Close(t) / Close(t-1))
//   RV(N) = sqrt((252 / N) * SUM_{last N} r^2)

export const TRADING_DAYS = 252;
export const RV_WINDOWS = [5, 10, 15, 20, 30, 60] as const;
export type RvWindow = (typeof RV_WINDOWS)[number];

/** Log returns aligned to input; index 0 is NaN. Non-positive / non-finite prices yield NaN. */
export function logReturns(closes: readonly number[]): number[] {
  const out = new Array<number>(closes.length).fill(NaN);
  for (let i = 1; i < closes.length; i++) {
    const a = closes[i - 1];
    const b = closes[i];
    if (a > 0 && b > 0 && Number.isFinite(a) && Number.isFinite(b)) out[i] = Math.log(b / a);
  }
  return out;
}

/** RV over returns[end-n+1 .. end]. Returns null if any return in the window is missing. */
export function realizedVol(returns: readonly number[], end: number, n: number): number | null {
  if (n < 1 || end - n + 1 < 1 || end >= returns.length) return null;
  let s = 0;
  for (let i = end - n + 1; i <= end; i++) {
    const r = returns[i];
    if (!Number.isFinite(r)) return null;
    s += r * r;
  }
  return Math.sqrt((TRADING_DAYS / n) * s);
}

/** RV series aligned to closes (null where not enough history). O(len) rolling sum. */
export function rvSeries(closes: readonly number[], n: number): (number | null)[] {
  const r = logReturns(closes);
  const out: (number | null)[] = new Array(closes.length).fill(null);
  let sum = 0;
  let valid = 0; // count of finite returns within window
  for (let i = 1; i < r.length; i++) {
    const x = r[i];
    if (Number.isFinite(x)) { sum += x * x; valid++; }
    const drop = i - n;
    if (drop >= 1) {
      const y = r[drop];
      if (Number.isFinite(y)) { sum -= y * y; valid--; }
    }
    if (i >= n && valid === n) out[i] = Math.sqrt((TRADING_DAYS / n) * Math.max(0, sum));
  }
  return out;
}

export type VolRegime = "low" | "medium" | "high";
/** Regimes aligned to strategy thresholds: <20% low, 20–30% medium, >=30% high. */
export function volRegime(rv: number): VolRegime {
  if (rv < 0.2) return "low";
  if (rv < 0.3) return "medium";
  return "high";
}
