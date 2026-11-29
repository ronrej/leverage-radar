// Node market-data providers for the GitHub Actions job. Full history each run (adjusted series stay consistent).
import type { Bar } from "../supabase/functions/_shared/core/index.ts";

export interface Provider { name: string; fetch(symbol: string): Promise<Bar[]> }

const nyDate = (ts: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(ts * 1000));
const ok = (b: Bar) => [b.open, b.high, b.low, b.close, b.adjClose].every((x) => typeof x === "number" && Number.isFinite(x) && x > 0);

export const yahoo: Provider = {
  name: "yahoo",
  async fetch(symbol) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?period1=915148800&period2=${Math.floor(Date.now() / 1000) + 86400}&interval=1d&events=div%2Csplit&includeAdjustedClose=true`;
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (LeverageRadar; +github-actions)" } });
    if (!res.ok) throw new Error(`yahoo ${symbol} HTTP ${res.status}`);
    const j = await res.json() as { chart?: { result?: Array<{ timestamp: number[]; indicators: { quote: Array<Record<string, number[]>>; adjclose?: Array<{ adjclose: number[] }> } }> } };
    const r = j.chart?.result?.[0];
    if (!r?.timestamp) throw new Error(`yahoo ${symbol}: empty`);
    const q = r.indicators.quote[0], adj = r.indicators.adjclose?.[0]?.adjclose ?? q.close;
    return r.timestamp.map((ts, i) => ({ date: nyDate(ts), open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], adjClose: adj[i] })).filter(ok);
  },
};

export const tiingo = (token: string): Provider => ({
  name: "tiingo",
  async fetch(symbol) {
    const res = await fetch(`https://api.tiingo.com/tiingo/daily/${symbol.toLowerCase()}/prices?startDate=1999-03-01&format=json&token=${token}`);
    if (!res.ok) throw new Error(`tiingo ${symbol} HTTP ${res.status}`);
    const rows = await res.json() as Array<Record<string, number | string>>;
    return rows.map((r) => ({ date: String(r.date).slice(0, 10), open: +r.open, high: +r.high, low: +r.low, close: +r.close, adjClose: +r.adjClose })).filter(ok);
  },
});

export const stooq: Provider = {
  name: "stooq",
  async fetch(symbol) {
    const res = await fetch(`https://stooq.com/q/d/l/?s=${symbol.toLowerCase()}.us&i=d`);
    if (!res.ok) throw new Error(`stooq ${symbol} HTTP ${res.status}`);
    const lines = (await res.text()).trim().split("\n");
    if (!/^date,open/i.test(lines[0] ?? "")) throw new Error(`stooq ${symbol}: unexpected response`);
    return lines.slice(1).map((l) => { const [date, o, h, lo, c] = l.split(","); return { date, open: +o, high: +h, low: +lo, close: +c, adjClose: +c }; }).filter(ok);
  },
};

export function chain(env: Record<string, string | undefined>): Provider[] {
  const t = env.TIINGO_API_KEY ? [tiingo(env.TIINGO_API_KEY)] : [];
  return [...t, yahoo, stooq];
}
