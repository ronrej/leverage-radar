// Data access (RLS-protected). Shared market data cached per session.
import { alignMarketData, type Bar, type MarketData, type StrategyParams, type Sym } from "@core";
import { supabase } from "./supabase";
import { loadMarketLocal, localApi } from "./localApi";

/** Artifact build: no backend — data imported into the viewer's private store. */
export const LOCAL = import.meta.env.VITE_LOCAL === "1";
/** GitHub Pages build: data comes from files the daily GitHub Action commits; personal data in this browser. */
export const STATIC = import.meta.env.VITE_STATIC === "1";
export const ARTIFACT = LOCAL && !STATIC;
export const REPO = (import.meta.env.VITE_REPO as string | undefined) ?? "";

export interface VolRow { date: string; close: number; ret: number | null; rv5: number | null; rv10: number | null; rv15: number | null; rv20: number | null; rv30: number | null; rv60: number | null; regime: string | null }
export interface ConfigRow { id: string; key: string; name: string; version: number; params: StrategyParams; is_default: boolean; tracked: boolean; created_at: string }
export interface DailyRow { date: string; config_id: string; rv: number; target_w: number; model_w: number; deviation: number; status: string; kind: string; is_rebalance_day: boolean; pending_w: number | null; explanation: string }
export interface SignalRow { id: string; event_key: string; created_at: string; signal_date: string; config_id: string; strategy_key: string; strategy_version: number; kind: string; status: string; rv: number; prev_tqqq: number; new_tqqq: number; reason: string; source: string; exec_date: string | null; exec_price_qld: number | null; exec_price_tqqq: number | null; notification_status: { logs?: { channel: string; status: string }[] } }
export interface JobRow { id: string; job: string; session_date: string | null; status: string; attempts: number; started_at: string; finished_at: string | null; details: Record<string, unknown>; error: string | null }
export interface Settings { user_id: string; active_strategy_key: string; conservative_band: number }
export interface Holding { user_id: string; symbol: "QLD" | "TQQQ" | "CASH"; units: number; cost_basis: number }
export interface NotifPrefs { user_id: string; telegram_enabled: boolean; telegram_chat_id: string | null; email_enabled: boolean; email: string | null; push_enabled: boolean; push_subscriptions: unknown[]; events: string[] }

function unwrap<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

async function pageAll<T>(build: (a: number, b: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, pageSize = 1000, parallel = 6): Promise<T[]> {
  const out: T[] = [];
  for (let base = 0; ; base += pageSize * parallel) {
    const pages = await Promise.all(Array.from({ length: parallel }, (_, k) => build(base + k * pageSize, base + (k + 1) * pageSize - 1)));
    let done = false;
    for (const p of pages) { const d = unwrap(p); out.push(...d); if (d.length < pageSize) { done = true; } }
    if (done) break;
  }
  return out;
}

let marketCache: Promise<{ bars: Record<Sym, Bar[]>; data: MarketData }> | null = null;
export function loadMarket(force = false) {
  if (LOCAL) return loadMarketLocal(force);
  if (!marketCache || force) {
    marketCache = (async () => {
      const syms: Sym[] = ["QQQ", "QLD", "TQQQ", "SPY"];
      const lists = await Promise.all(syms.map((s) => pageAll<{ date: string; open: number; high: number; low: number; close: number; adj_close: number }>(
        (a, b) => supabase.from("market_prices").select("date,open,high,low,close,adj_close").eq("symbol", s).order("date").range(a, b))));
      const bars = {} as Record<Sym, Bar[]>;
      syms.forEach((s, i) => { bars[s] = lists[i].map((r) => ({ date: r.date, open: r.open, high: r.high, low: r.low, close: r.close, adjClose: r.adj_close })); });
      return { bars, data: alignMarketData(bars) };
    })();
    marketCache.catch(() => { marketCache = null; });
  }
  return marketCache;
}

const remoteApi = {
  latestPrices: async () => {
    const out: Partial<Record<Sym, { date: string; close: number; prevClose: number | null; fetched_at: string }>> = {};
    await Promise.all((["QQQ", "QLD", "TQQQ"] as Sym[]).map(async (s) => {
      const rows = unwrap(await supabase.from("market_prices").select("date,close,fetched_at").eq("symbol", s).order("date", { ascending: false }).limit(2));
      if (rows?.[0]) out[s] = { date: rows[0].date, close: rows[0].close, prevClose: rows[1]?.close ?? null, fetched_at: rows[0].fetched_at };
    }));
    return out;
  },
  recentVol: async (n = 30) => unwrap(await supabase.from("volatility_metrics").select("*").order("date", { ascending: false }).limit(n)) as VolRow[],
  allVol: () => pageAll<VolRow>((a, b) => supabase.from("volatility_metrics").select("*").order("date").range(a, b)),
  configs: async () => unwrap(await supabase.from("strategy_configs").select("*").order("key").order("version", { ascending: false })) as ConfigRow[],
  recentDaily: async (configId: string, n = 10) => unwrap(await supabase.from("strategy_daily").select("*").eq("config_id", configId).order("date", { ascending: false }).limit(n)) as DailyRow[],
  allDaily: (configId: string) => pageAll<Pick<DailyRow, "date" | "target_w" | "model_w" | "rv" | "kind" | "status" | "is_rebalance_day">>((a, b) => supabase.from("strategy_daily").select("date,target_w,model_w,rv,kind,status,is_rebalance_day").eq("config_id", configId).order("date").range(a, b)),
  signals: async (limit = 500) => unwrap(await supabase.from("strategy_signals").select("*").order("signal_date", { ascending: false }).limit(limit)) as SignalRow[],
  jobs: async (n = 15) => unwrap(await supabase.from("job_execution_logs").select("*").order("started_at", { ascending: false }).limit(n)) as JobRow[],
  settings: async () => unwrap(await supabase.from("user_settings").select("*").maybeSingle()) as Settings | null,
  saveSettings: async (s: Partial<Settings>) => {
    const { data: { user } } = await supabase.auth.getUser();
    unwrap(await supabase.from("user_settings").upsert({ user_id: user!.id, ...s, updated_at: new Date().toISOString() }));
  },
  holdings: async () => unwrap(await supabase.from("portfolio_holdings").select("*")) as Holding[],
  saveHoldings: async (h: Omit<Holding, "user_id">[]) => {
    const { data: { user } } = await supabase.auth.getUser();
    unwrap(await supabase.from("portfolio_holdings").upsert(h.map((x) => ({ ...x, user_id: user!.id, updated_at: new Date().toISOString() }))));
  },
  addTransaction: async (t: { trade_date: string; symbol: string; side: string; units: number; price: number; commission: number; tax: number; note?: string }) => {
    const { data: { user } } = await supabase.auth.getUser();
    unwrap(await supabase.from("portfolio_transactions").insert({ ...t, user_id: user!.id }));
  },
  transactions: async () => unwrap(await supabase.from("portfolio_transactions").select("*").order("trade_date", { ascending: false }).limit(200)) as Array<Record<string, string | number>>,
  prefs: async () => unwrap(await supabase.from("notification_preferences").select("*").maybeSingle()) as NotifPrefs | null,
  savePrefs: async (p: Partial<NotifPrefs>) => {
    const { data: { user } } = await supabase.auth.getUser();
    unwrap(await supabase.from("notification_preferences").upsert({ user_id: user!.id, ...p, updated_at: new Date().toISOString() }));
  },
  notifLogs: async () => unwrap(await supabase.from("notification_logs").select("*").order("created_at", { ascending: false }).limit(50)) as Array<Record<string, string>>,
  testNotification: async () => {
    const { data, error } = await supabase.functions.invoke("test-notification", { body: {} });
    if (error) throw error; return data;
  },
  saveBacktest: async (r: { name: string; config: unknown; metrics: unknown; benchmarks: unknown; data_start: string; data_end: string }) => {
    const { data: { user } } = await supabase.auth.getUser();
    unwrap(await supabase.from("backtest_results").insert({ ...r, user_id: user!.id, engine_version: "1.0.0" }));
  },
  backtests: async () => unwrap(await supabase.from("backtest_results").select("id,name,created_at,config,metrics,data_start,data_end").order("created_at", { ascending: false }).limit(50)) as Array<Record<string, unknown>>,
  createStrategyVersion: async (key: string, name: string, params: StrategyParams) => {
    const { data: { user } } = await supabase.auth.getUser();
    const existing = unwrap(await supabase.from("strategy_configs").select("version").eq("key", key).order("version", { ascending: false }).limit(1)) as { version: number }[];
    unwrap(await supabase.from("strategy_configs").insert({ key, name, version: (existing[0]?.version ?? 0) + 1, params, created_by: user!.id, is_default: false, tracked: true }));
  },
};

export const api = (LOCAL ? localApi : remoteApi) as typeof remoteApi & Partial<Pick<typeof localApi, "logImport">>;

/** Latest version per strategy key. */
export const latestConfigs = (c: ConfigRow[]) => { const m = new Map<string, ConfigRow>(); for (const x of c) if (!m.has(x.key)) m.set(x.key, x); return [...m.values()]; };
