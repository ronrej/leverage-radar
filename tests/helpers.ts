// TEST-ONLY synthetic data (seeded). Never used by the app or shown as results.
import { alignMarketData, type Bar, nextTradingDay } from "../supabase/functions/_shared/core/index.ts";

export function prng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
export function gauss(rand: () => number) { const u = Math.max(rand(), 1e-12), v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

export function syntheticMarket(days = 1500, seed = 7, start = "2015-01-02") {
  const rand = prng(seed);
  const bars: Record<string, Bar[]> = { QQQ: [], QLD: [], TQQQ: [], SPY: [] };
  let d = start, q = 100, l2 = 50, l3 = 30, sp = 200;
  for (let i = 0; i < days; i++) {
    const vol = i % 400 < 300 ? 0.15 : 0.45; // regime switches
    const r = 0.0004 + (vol / Math.sqrt(252)) * gauss(rand);
    const prevQ = q; q *= 1 + r; l2 *= 1 + 2 * r - 0.00004; l3 *= 1 + 3 * r - 0.00006; sp *= 1 + 0.8 * r;
    const push = (k: string, c: number, o: number) => bars[k].push({ date: d, open: o, high: Math.max(o, c), low: Math.min(o, c), close: c, adjClose: c });
    push("QQQ", q, prevQ); push("QLD", l2, l2 / (1 + 2 * r * 0.3)); push("TQQQ", l3, l3 / (1 + 3 * r * 0.3)); push("SPY", sp, sp);
    d = nextTradingDay(d);
  }
  return { bars, data: alignMarketData(bars as never) };
}
