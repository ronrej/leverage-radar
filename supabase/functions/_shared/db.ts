import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { alignMarketData, type Bar, type MarketData, type Sym } from "./core/backtest.ts";
import type { StrategyParams } from "./core/strategy.ts";

export const SYMS: Sym[] = ["QQQ", "QLD", "TQQQ", "SPY"];

export function serviceClient(): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
}

/** Allow cron (CRON_SECRET) or service-role callers only. */
export function isAuthorizedJob(req: Request): boolean {
  const auth = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const cron = Deno.env.get("CRON_SECRET"), svc = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  return !!auth && (auth === cron || auth === svc);
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { "Content-Type": "application/json", ...cors } });
export const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };

/** Paginated read (PostgREST caps rows per request). */
export async function selectAll<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, page = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += page) {
    const { data, error } = await q(from, from + page - 1);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < page) break;
  }
  return out;
}

interface PriceRow { symbol: Sym; date: string; open: number; high: number; low: number; close: number; adj_close: number }
export async function loadBars(db: SupabaseClient, from = "1999-01-01"): Promise<Record<Sym, Bar[]>> {
  const rows = await selectAll<PriceRow>((a, b) => db.from("market_prices").select("symbol,date,open,high,low,close,adj_close").gte("date", from).order("date").order("symbol").range(a, b));
  const bars = { QQQ: [], QLD: [], TQQQ: [], SPY: [] } as Record<Sym, Bar[]>;
  for (const r of rows) bars[r.symbol].push({ date: r.date, open: r.open, high: r.high, low: r.low, close: r.close, adjClose: r.adj_close });
  return bars;
}
export async function loadMarketData(db: SupabaseClient, from?: string): Promise<{ bars: Record<Sym, Bar[]>; data: MarketData }> {
  const bars = await loadBars(db, from);
  return { bars, data: alignMarketData(bars) };
}

export async function upsertBars(db: SupabaseClient, symbol: Sym, bars: Bar[], source: string) {
  const rows = bars.map((b) => ({ symbol, date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, adj_close: b.adjClose,
    volume: b.volume ?? null, dividend: b.dividend ?? 0, split_ratio: b.split ?? 1, source, fetched_at: new Date().toISOString() }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from("market_prices").upsert(rows.slice(i, i + 500), { onConflict: "symbol,date" });
    if (error) throw error;
  }
}

export interface ConfigRow { id: string; key: string; name: string; version: number; params: StrategyParams; is_default: boolean; tracked: boolean }
/** Latest version of each tracked strategy key. */
export async function trackedConfigs(db: SupabaseClient): Promise<ConfigRow[]> {
  const { data, error } = await db.from("strategy_configs").select("*").eq("tracked", true).order("version", { ascending: false });
  if (error) throw error;
  const seen = new Set<string>(); const out: ConfigRow[] = [];
  for (const c of data as ConfigRow[]) if (!seen.has(c.key)) { seen.add(c.key); out.push(c); }
  return out;
}
