// Swappable market-data layer. Primary provider from env DATA_PROVIDER (tiingo | yahoo),
// automatic fallback to the other on failure. All bars: NY session date, raw OHLC + adjusted close.
import type { Bar } from "../core/backtest.ts";

export interface MarketDataProvider {
  name: string;
  fetchDaily(symbol: string, from: string, to: string): Promise<Bar[]>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseMs = 1500): Promise<T> {
  let err: unknown;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (e) { err = e; if (i < attempts - 1) await sleep(baseMs * 2 ** i); }
  }
  throw err;
}

// ---------- Tiingo (recommended: reliable EOD, adjusted prices, dividends, splits) ----------
export class TiingoProvider implements MarketDataProvider {
  name = "tiingo";
  constructor(private token: string) {}
  async fetchDaily(symbol: string, from: string, to: string): Promise<Bar[]> {
    const url = `https://api.tiingo.com/tiingo/daily/${symbol.toLowerCase()}/prices?startDate=${from}&endDate=${to}&format=json&token=${this.token}`;
    const res = await fetch(url, { headers: { "Content-Type": "application/json" } });
    if (!res.ok) throw new Error(`tiingo ${symbol} HTTP ${res.status}`);
    const rows = await res.json() as Array<Record<string, number | string>>;
    return rows.map((r) => ({
      date: String(r.date).slice(0, 10),
      open: +r.open, high: +r.high, low: +r.low, close: +r.close, adjClose: +r.adjClose,
      volume: +r.volume, dividend: +(r.divCash ?? 0), split: +(r.splitFactor ?? 1),
    }));
  }
}

// ---------- Yahoo Finance (fallback; unofficial endpoint, subject to availability & ToS) ----------
export class YahooProvider implements MarketDataProvider {
  name = "yahoo";
  async fetchDaily(symbol: string, from: string, to: string): Promise<Bar[]> {
    const p1 = Math.floor(Date.parse(from + "T00:00:00Z") / 1000);
    const p2 = Math.floor(Date.parse(to + "T23:59:59Z") / 1000) + 86400;
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?period1=${p1}&period2=${p2}&interval=1d&events=div%2Csplit&includeAdjustedClose=true`;
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (LeverageRadar)" } });
    if (!res.ok) throw new Error(`yahoo ${symbol} HTTP ${res.status}`);
    const j = await res.json();
    const r = j?.chart?.result?.[0];
    if (!r?.timestamp) throw new Error(`yahoo ${symbol}: empty result`);
    const q = r.indicators.quote[0], adj = r.indicators.adjclose?.[0]?.adjclose ?? q.close;
    const divs: Record<string, number> = {}, splits: Record<string, number> = {};
    const nyDate = (ts: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(ts * 1000));
    for (const v of Object.values(r.events?.dividends ?? {}) as Array<{ date: number; amount: number }>) divs[nyDate(v.date)] = v.amount;
    for (const v of Object.values(r.events?.splits ?? {}) as Array<{ date: number; numerator: number; denominator: number }>) splits[nyDate(v.date)] = v.numerator / v.denominator;
    const out: Bar[] = [];
    r.timestamp.forEach((ts: number, i: number) => {
      const b = { date: nyDate(ts), open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], adjClose: adj[i], volume: q.volume[i] };
      if ([b.open, b.high, b.low, b.close, b.adjClose].every((x) => typeof x === "number" && x > 0))
        out.push({ ...b, dividend: divs[b.date] ?? 0, split: splits[b.date] ?? 1 });
    });
    return out.filter((b) => b.date >= from && b.date <= to);
  }
}

export function providerChain(): MarketDataProvider[] {
  const token = Deno.env.get("TIINGO_API_KEY");
  const pref = (Deno.env.get("DATA_PROVIDER") ?? (token ? "tiingo" : "yahoo")).toLowerCase();
  const tiingo = token ? new TiingoProvider(token) : null;
  const yahoo = new YahooProvider();
  const list = pref === "tiingo" && tiingo ? [tiingo, yahoo] : tiingo ? [yahoo, tiingo] : [yahoo];
  return list;
}

/** Fetch with retry per provider, falling back down the chain. */
export async function fetchWithFallback(symbol: string, from: string, to: string): Promise<{ bars: Bar[]; source: string; errors: string[] }> {
  const errors: string[] = [];
  for (const p of providerChain()) {
    try {
      const bars = await withRetry(() => p.fetchDaily(symbol, from, to));
      if (bars.length) return { bars, source: p.name, errors };
      errors.push(`${p.name}: no bars`);
    } catch (e) { errors.push(`${p.name}: ${(e as Error).message}`); }
  }
  throw new Error(`all providers failed for ${symbol}: ${errors.join(" | ")}`);
}
