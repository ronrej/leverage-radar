// Parse daily OHLC CSV exports: Yahoo, Stooq, Tiingo, Nasdaq.com, IBKR/generic (header-detected).
import type { Bar, Sym } from "@core";

export function guessSymbol(name: string): Sym | null {
  const n = name.toLowerCase();
  if (/tqqq/.test(n)) return "TQQQ";
  if (/qld/.test(n)) return "QLD";
  if (/spy/.test(n)) return "SPY";
  if (/qqq/.test(n)) return "QQQ";
  return null;
}

const num = (s: string | undefined) => { if (s == null) return NaN; const v = parseFloat(s.replace(/[$,\s"]/g, "")); return v; };
function normDate(s: string): string | null {
  s = s.trim().replace(/"/g, "");
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s); if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`; // US M/D/Y
  m = /^(\d{4})\/(\d{2})\/(\d{2})/.exec(s); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

export interface ParseResult { bars: Bar[]; format: string; hasAdj: boolean; skipped: number }

export function parseCsv(text: string): ParseResult {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  if (lines.length < 2) throw new Error("קובץ ריק");
  const sep = lines[0].includes(";") && !lines[0].includes(",") ? ";" : lines[0].includes("\t") ? "\t" : ",";
  const head = lines[0].split(sep).map((h) => h.trim().replace(/"/g, "").toLowerCase());
  const find = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const iD = find("date", "datetime", "time", "timestamp"), iO = find("open"), iH = find("high"), iL = find("low"), iC = find("close", "close/last", "last");
  const iA = find("adj close", "adjclose", "adj_close", "adjusted close", "adjusted_close");
  if ([iD, iO, iH, iL, iC].some((i) => i < 0)) throw new Error(`עמודות חסרות. נמצא: ${head.join(", ")} — נדרש Date, Open, High, Low, Close`);
  const format = iA >= 0 ? (head.includes("divcash") ? "Tiingo" : "Yahoo") : head.includes("close/last") ? "Nasdaq" : "OHLC";
  const bars: Bar[] = []; let skipped = 0;
  for (const l of lines.slice(1)) {
    const c = l.split(sep);
    const date = normDate(c[iD] ?? "");
    const b = { date: date ?? "", open: num(c[iO]), high: num(c[iH]), low: num(c[iL]), close: num(c[iC]), adjClose: iA >= 0 ? num(c[iA]) : num(c[iC]) };
    if (!date || ![b.open, b.high, b.low, b.close, b.adjClose].every((x) => Number.isFinite(x) && x > 0)) { skipped++; continue; }
    bars.push(b);
  }
  bars.sort((a, b) => a.date.localeCompare(b.date));
  const dedup = bars.filter((b, i) => i === 0 || b.date !== bars[i - 1].date);
  return { bars: dedup, format, hasAdj: iA >= 0, skipped };
}
