// Data integrity checks before any signal is produced.
import type { Bar } from "./backtest.ts";
import { isTradingDay, prevTradingDay, tradingDaysBetween } from "./calendar.ts";

export interface DataCheck { ok: boolean; stale: boolean; latest: string | null; expected: string; issues: string[] }

export function validateBars(bars: Bar[], expectedSession: string, minHistory = 61): DataCheck {
  const issues: string[] = [];
  if (!bars.length) return { ok: false, stale: true, latest: null, expected: expectedSession, issues: ["no data"] };
  const sorted = [...bars].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted[sorted.length - 1].date;
  const stale = latest < expectedSession;
  if (stale) issues.push(`latest bar ${latest} older than expected session ${expectedSession}`);
  if (sorted.length < minHistory) issues.push(`only ${sorted.length} bars (need ≥ ${minHistory})`);
  const tail = sorted.slice(-minHistory);
  for (let i = 0; i < tail.length; i++) {
    const b = tail[i];
    if (![b.open, b.high, b.low, b.close, b.adjClose].every((x) => Number.isFinite(x) && x > 0)) issues.push(`invalid prices on ${b.date}`);
    if (b.high < b.low) issues.push(`high<low on ${b.date}`);
    if (i > 0) {
      const gap = tradingDaysBetween(tail[i - 1].date, b.date);
      if (gap > 1) issues.push(`missing ${gap - 1} session(s) before ${b.date}`);
      const r = Math.abs(Math.log(b.adjClose / tail[i - 1].adjClose));
      if (r > 0.6) issues.push(`suspicious move ${(r * 100).toFixed(1)}% on ${b.date} (unadjusted split?)`);
    }
    if (!isTradingDay(b.date)) issues.push(`bar on non-trading day ${b.date}`);
  }
  return { ok: !stale && issues.length === 0, stale, latest, expected: expectedSession, issues };
}

export { prevTradingDay };
