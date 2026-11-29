// Artifact mode: same interface as the Supabase api, computed in the browser from imported price files.
import {
  alignMarketData, CONSERVATIVE, nextTradingDay, PRIMARY, rvSeries, RV_WINDOWS, trackStrategy, volRegime,
  type Bar, type MarketData, type StrategyParams, type Sym,
} from "@core";
import * as store from "./store";
import type { ConfigRow, DailyRow, Holding, JobRow, NotifPrefs, Settings, SignalRow, VolRow } from "./api";

type Market = { bars: Record<Sym, Bar[]>; data: MarketData };
let marketP: Promise<Market> | null = null;
let derivedP: Promise<Derived> | null = null;

export function loadMarketLocal(force = false) {
  if (!marketP || force) { marketP = store.loadPrices().then((bars) => ({ bars, data: alignMarketData(bars) })); derivedP = null; }
  return marketP;
}
export function invalidate() { marketP = null; derivedP = null; }

const DEFAULTS: ConfigRow[] = [
  { id: "rv15_adaptive@1", key: "rv15_adaptive", name: PRIMARY.name, version: 1, params: PRIMARY.params, is_default: true, tracked: true, created_at: "2026-11-29" },
  { id: "rv20_conservative@1", key: "rv20_conservative", name: CONSERVATIVE.name, version: 1, params: CONSERVATIVE.params, is_default: true, tracked: true, created_at: "2026-11-29" },
];
async function allConfigs(): Promise<ConfigRow[]> {
  const custom = await store.getJSON<ConfigRow[]>("configs", []);
  return [...DEFAULTS, ...custom].sort((a, b) => a.key.localeCompare(b.key) || b.version - a.version);
}

interface Derived { vol: VolRow[]; daily: Map<string, DailyRow[]>; signals: SignalRow[] }
async function derived(): Promise<Derived> {
  if (!derivedP) derivedP = (async () => {
    const { bars, data } = await loadMarketLocal();
    const rv: Record<number, (number | null)[]> = {};
    for (const w of RV_WINDOWS) rv[w] = rvSeries(data.close.QQQ, w);
    const vol: VolRow[] = data.dates.map((d, i) => ({
      date: d, close: data.close.QQQ[i], ret: i && data.close.QQQ[i - 1] > 0 ? Math.log(data.close.QQQ[i] / data.close.QQQ[i - 1]) : null,
      rv5: rv[5][i], rv10: rv[10][i], rv15: rv[15][i], rv20: rv[20][i], rv30: rv[30][i], rv60: rv[60][i], regime: rv[20][i] != null ? volRegime(rv[20][i]!) : null,
    }));
    const configs = await allConfigs();
    const openOf = (s: Sym) => new Map(bars[s].map((b) => [b.date, b.open]));
    const oq = openOf("QLD"), ot = openOf("TQQQ");
    const daily = new Map<string, DailyRow[]>(); const signals: SignalRow[] = [];
    for (const c of configs) {
      const rows = trackStrategy(data, rvSeries(data.close.QQQ, c.params.window), c.params, null);
      daily.set(c.id, rows.map((r) => ({ date: r.date, config_id: c.id, rv: r.rv, target_w: r.target, model_w: r.modelW, deviation: r.deviation, status: r.status, kind: r.kind, is_rebalance_day: r.isRebalanceDay, pending_w: r.pending, explanation: r.explanation })));
      let prev = "HOLD";
      for (const r of rows) {
        const official = r.kind === "official", early = r.kind === "early_warning" && r.status !== prev;
        prev = r.status;
        if (!official && !early) continue;
        const ex = nextTradingDay(r.date);
        signals.push({ id: `${c.id}:${r.date}:${r.kind}`, event_key: `${r.kind}:${c.key}:v${c.version}:${r.date}`, created_at: r.date + "T21:00:00Z", signal_date: r.date,
          config_id: c.id, strategy_key: c.key, strategy_version: c.version, kind: r.kind, status: r.status, rv: r.rv, prev_tqqq: r.modelW, new_tqqq: official ? r.target : r.target,
          reason: r.explanation, source: "local", exec_date: official ? ex : null, exec_price_qld: official ? oq.get(ex) ?? null : null, exec_price_tqqq: official ? ot.get(ex) ?? null : null, notification_status: {} });
      }
    }
    signals.sort((a, b) => b.signal_date.localeCompare(a.signal_date));
    return { vol, daily, signals };
  })();
  return derivedP;
}

const user = "local";
const STATIC = import.meta.env.VITE_STATIC === "1";
async function fetchJson<T>(path: string, fb: T): Promise<T> {
  try { const r = await fetch(path, { cache: "no-cache" }); return r.ok ? ((await r.json()) as T) : fb; } catch { return fb; }
}
interface RepoSignal { event_key: string; created_at: string; signal_date: string; strategy_key: string; strategy_version: number; kind: string; status: string; rv: number; prev_tqqq: number; new_tqqq: number; reason: string; source: string; exec_date: string | null; exec_price_qld: number | null; exec_price_tqqq: number | null; notified: boolean }
export const localApi = {
  latestPrices: async () => {
    const { bars } = await loadMarketLocal();
    const out: Partial<Record<Sym, { date: string; close: number; prevClose: number | null; fetched_at: string }>> = {};
    for (const s of ["QQQ", "QLD", "TQQQ"] as Sym[]) { const b = bars[s]; if (b.length) out[s] = { date: b[b.length - 1].date, close: b[b.length - 1].close, prevClose: b[b.length - 2]?.close ?? null, fetched_at: "" }; }
    return out;
  },
  recentVol: async (n = 30) => (await derived()).vol.slice(-n).reverse(),
  allVol: async () => (await derived()).vol,
  configs: allConfigs,
  recentDaily: async (id: string, n = 10) => ((await derived()).daily.get(id) ?? []).slice(-n).reverse(),
  allDaily: async (id: string) => (await derived()).daily.get(id) ?? [],
  signals: async (limit = 500): Promise<SignalRow[]> => {
    if (!STATIC) return (await derived()).signals.slice(0, limit);
    const rows = await fetchJson<RepoSignal[]>("./data/signals.json", []);
    return rows.map((s) => ({ ...s, id: s.event_key, config_id: `${s.strategy_key}@${s.strategy_version}`,
      notification_status: { logs: s.notified ? [{ channel: "telegram", status: "sent" }] : [] } }))
      .sort((a, b) => b.signal_date.localeCompare(a.signal_date)).slice(0, limit);
  },
  jobs: async (n = 15): Promise<JobRow[]> => STATIC ? (await fetchJson<JobRow[]>("./data/runs.json", [])).slice(0, n) : (await store.getJSON<JobRow[]>("imports", [])).slice(0, n),
  settings: async () => store.getJSON<Settings>("settings", { user_id: user, active_strategy_key: "rv15_adaptive", conservative_band: 0 }),
  saveSettings: async (s: Partial<Settings>) => { const cur = await localApi.settings(); await store.setJSON("settings", { ...cur, ...s }); },
  holdings: async () => store.getJSON<Holding[]>("holdings", []),
  saveHoldings: async (h: Omit<Holding, "user_id">[]) => store.setJSON("holdings", h.map((x) => ({ ...x, user_id: user }))),
  addTransaction: async (t: Record<string, unknown>) => { const l = await store.getJSON<Record<string, unknown>[]>("transactions", []); await store.setJSON("transactions", [{ ...t, id: crypto.randomUUID() }, ...l].slice(0, 500)); },
  transactions: async () => store.getJSON<Array<Record<string, string | number>>>("transactions", []),
  prefs: async () => null as NotifPrefs | null,
  savePrefs: async (_p: Partial<NotifPrefs>) => { throw new Error("התראות זמינות רק בפריסת הענן (Supabase)"); },
  notifLogs: async () => [] as Array<Record<string, string>>,
  testNotification: async () => { throw new Error("התראות זמינות רק בפריסת הענן"); },
  saveBacktest: async (r: { name: string; config: unknown; metrics: unknown; benchmarks: unknown; data_start: string; data_end: string }) => {
    const l = await store.getJSON<unknown[]>("backtests", []);
    await store.setJSON("backtests", [{ ...r, id: crypto.randomUUID(), created_at: new Date().toISOString() }, ...l].slice(0, 30));
  },
  backtests: async () => store.getJSON<Array<Record<string, unknown>>>("backtests", []),
  createStrategyVersion: async (key: string, name: string, params: StrategyParams) => {
    const all = await allConfigs();
    const version = Math.max(0, ...all.filter((c) => c.key === key).map((c) => c.version)) + 1;
    const custom = await store.getJSON<ConfigRow[]>("configs", []);
    await store.setJSON("configs", [...custom, { id: `${key}@${version}`, key, name, version, params, is_default: false, tracked: true, created_at: new Date().toISOString() }]);
    derivedP = null;
  },
  logImport: async (entry: { session: string; details: Record<string, unknown> }) => {
    const l = await store.getJSON<JobRow[]>("imports", []);
    const now = new Date().toISOString();
    await store.setJSON("imports", [{ id: crypto.randomUUID(), job: "import", session_date: entry.session, status: "success", attempts: 1, started_at: now, finished_at: now, details: entry.details, error: null }, ...l].slice(0, 30));
  },
};
