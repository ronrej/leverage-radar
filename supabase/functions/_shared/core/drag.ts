// Volatility drag of a daily-reset L× fund relative to the leveraged LOG return of the underlying.
//   Drag(L) ≈ 0.5 · L · (L − 1) · RV²   →  QLD: RV², TQQQ: 3·RV², extra: 2·RV²
// Theoretical drag is NOT a loss forecast and excludes financing, fees, dividends and tracking error.
import { TRADING_DAYS } from "./volatility.ts";

export const theoreticalDrag = (L: number, rv: number) => 0.5 * L * (L - 1) * rv * rv;
export const dragQld = (rv: number) => theoreticalDrag(2, rv);
export const dragTqqq = (rv: number) => theoreticalDrag(3, rv);
export const extraDrag = (rv: number) => dragTqqq(rv) - dragQld(rv);

/**
 * Realized annualized drag over a window: L × Σ ln(1+r_QQQ) − Σ ln(1+r_fund), scaled by 252/n.
 * Positive = the fund lagged its leveraged log-return benchmark (includes fees/financing/tracking).
 */
export function realizedDrag(underlying: readonly number[], fund: readonly number[], L: number, start: number, end: number): number | null {
  if (start < 1 || end >= underlying.length || end < start) return null;
  let lu = 0, lf = 0;
  for (let i = start; i <= end; i++) {
    const u0 = underlying[i - 1], u1 = underlying[i], f0 = fund[i - 1], f1 = fund[i];
    if (!(u0 > 0 && u1 > 0 && f0 > 0 && f1 > 0)) return null;
    lu += Math.log(u1 / u0); lf += Math.log(f1 / f0);
  }
  const n = end - start + 1;
  return (L * lu - lf) * (TRADING_DAYS / n);
}

/** Rolling realized drag series (aligned, null until enough data). */
export function rollingRealizedDrag(underlying: readonly number[], fund: readonly number[], L: number, window = 63): (number | null)[] {
  return underlying.map((_, i) => (i >= window ? realizedDrag(underlying, fund, L, i - window + 1, i) : null));
}

/** Cumulative comparison: fund growth vs. exp(L × log growth of underlying), from index `from`. */
export function leveragedLogComparison(underlying: readonly number[], fund: readonly number[], L: number, from = 0) {
  const fundIdx: number[] = [], benchIdx: number[] = [];
  for (let i = from; i < underlying.length; i++) {
    fundIdx.push(fund[i] / fund[from]);
    benchIdx.push(Math.exp(L * Math.log(underlying[i] / underlying[from])));
  }
  return { fundIdx, benchIdx };
}
