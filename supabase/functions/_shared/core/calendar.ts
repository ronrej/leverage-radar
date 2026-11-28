// NYSE trading calendar (America/New_York): full holidays, early closes, special closures.
// Dates are ISO 'YYYY-MM-DD' strings handled as UTC calendar dates.
import type { Frequency } from "./strategy.ts";

const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const toUTC = (s: string) => new Date(s + "T00:00:00Z");
const fromUTC = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => { const d = toUTC(s); d.setUTCDate(d.getUTCDate() + n); return fromUTC(d); };
export const weekday = (s: string) => toUTC(s).getUTCDay(); // 0 Sun..6 Sat

function nthWeekday(y: number, m: number, wd: number, n: number): string {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  return ymd(y, m, 1 + ((wd - first + 7) % 7) + (n - 1) * 7);
}
function lastWeekday(y: number, m: number, wd: number): string {
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lw = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return ymd(y, m, lastDay - ((lw - wd + 7) % 7));
}
function easter(y: number): string { // Anonymous Gregorian algorithm
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return ymd(y, month, day);
}
function observed(s: string): string { const w = weekday(s); return w === 6 ? addDays(s, -1) : w === 0 ? addDays(s, 1) : s; }

const SPECIAL_CLOSURES = new Set([
  "2001-09-11", "2001-09-12", "2001-09-13", "2001-09-14", "2004-06-11", "2007-01-02",
  "2012-10-29", "2012-10-30", "2018-12-05", "2025-01-09",
]);

const holidayCache = new Map<number, Set<string>>();
export function nyseHolidays(y: number): Set<string> {
  const c = holidayCache.get(y); if (c) return c;
  const h = new Set<string>();
  const ny = ymd(y, 1, 1), nyw = weekday(ny);
  if (nyw === 0) h.add(ymd(y, 1, 2)); else if (nyw !== 6) h.add(ny); // Sat New Year → no observance
  h.add(nthWeekday(y, 1, 1, 3));            // MLK
  h.add(nthWeekday(y, 2, 1, 3));            // Washington's Birthday
  h.add(addDays(easter(y), -2));            // Good Friday
  h.add(lastWeekday(y, 5, 1));              // Memorial Day
  if (y >= 2022) h.add(observed(ymd(y, 6, 19))); // Juneteenth
  h.add(observed(ymd(y, 7, 4)));            // Independence Day
  h.add(nthWeekday(y, 9, 1, 1));            // Labor Day
  h.add(nthWeekday(y, 11, 4, 4));           // Thanksgiving
  h.add(observed(ymd(y, 12, 25)));          // Christmas
  for (const s of SPECIAL_CLOSURES) if (s.startsWith(String(y))) h.add(s);
  holidayCache.set(y, h);
  return h;
}

export function isTradingDay(s: string): boolean {
  const w = weekday(s);
  if (w === 0 || w === 6) return false;
  return !nyseHolidays(+s.slice(0, 4)).has(s);
}

export function isEarlyClose(s: string): boolean {
  if (!isTradingDay(s)) return false;
  const y = +s.slice(0, 4);
  if (s === ymd(y, 7, 3)) return true;
  if (s === addDays(nthWeekday(y, 11, 4, 4), 1)) return true;
  if (s === ymd(y, 12, 24)) return true;
  return false;
}

/** Market close in NY minutes-after-midnight. */
export const closeMinutes = (s: string) => (isEarlyClose(s) ? 13 * 60 : 16 * 60);

export function nextTradingDay(s: string): string { let d = addDays(s, 1); while (!isTradingDay(d)) d = addDays(d, 1); return d; }
export function prevTradingDay(s: string): string { let d = addDays(s, -1); while (!isTradingDay(d)) d = addDays(d, -1); return d; }

export function lastTradingDayOfMonth(y: number, m: number): string {
  let d = ymd(y, m, new Date(Date.UTC(y, m, 0)).getUTCDate());
  while (!isTradingDay(d)) d = addDays(d, -1);
  return d;
}

const isoWeekKey = (s: string) => { const d = toUTC(s); const w = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - w); return fromUTC(d); };

/** Is `s` an official rebalance-check day for the cadence (decided from the calendar only — no data peeking). */
export function isRebalanceDay(s: string, f: Frequency): boolean {
  if (!isTradingDay(s)) return false;
  if (f === "daily") return true;
  const n = nextTradingDay(s);
  if (f === "weekly") return isoWeekKey(n) !== isoWeekKey(s);
  const monthChange = n.slice(0, 7) !== s.slice(0, 7);
  if (f === "monthly") return monthChange;
  return monthChange && [3, 6, 9, 12].includes(+s.slice(5, 7)); // quarterly
}

/** First rebalance day on/after `s`. */
export function nextRebalanceDate(s: string, f: Frequency): string {
  let d = isTradingDay(s) ? s : nextTradingDay(s);
  for (let i = 0; i < 400; i++) { if (isRebalanceDay(d, f)) return d; d = nextTradingDay(d); }
  throw new Error("no rebalance date found");
}

/** Current date/time in New York (DST aware via Intl). */
export function nyClock(now: Date = new Date()): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const g = (t: string) => parts.find((p) => p.type === t)!.value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, minutes: +g("hour") * 60 + +g("minute") };
}

/** Latest session whose EOD data should be published: close + delay has passed in NY. */
export function expectedLatestSession(now: Date = new Date(), readyDelayMin = 60): string {
  const { date, minutes } = nyClock(now);
  if (isTradingDay(date) && minutes >= closeMinutes(date) + readyDelayMin) return date;
  return prevTradingDay(date);
}

export function tradingDaysBetween(a: string, b: string): number { // sessions in (a, b]
  let n = 0, d = a; while (d < b) { d = nextTradingDay(d); if (d <= b) n++; } return n;
}
