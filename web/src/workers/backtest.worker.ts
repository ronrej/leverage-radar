/// <reference lib="webworker" />
import {
  gridSearch, overfitWarnings, runBacktest, runBenchmarks, walkForward,
  type BacktestOptions, type GridSpec, type MarketData, type Objective, type StrategyParams,
} from "@core";

let data: MarketData | null = null;
const cache = new Map<number, (number | null)[]>();

export type WorkerReq =
  | { id: number; kind: "init"; data: MarketData }
  | { id: number; kind: "backtest"; params: StrategyParams; opts: BacktestOptions }
  | { id: number; kind: "grid"; grid: GridSpec; train: { start: string; end: string }; test: { start: string; end: string } | null; opts: BacktestOptions; objective: Objective }
  | { id: number; kind: "wf"; grid: GridSpec; trainYears: number; testYears: number; opts: BacktestOptions; objective: Objective };

self.onmessage = (e: MessageEvent<WorkerReq>) => {
  const m = e.data;
  try {
    if (m.kind === "init") { data = m.data; cache.clear(); return post(m.id, { ok: true }); }
    if (!data) throw new Error("no data");
    if (m.kind === "backtest") {
      const pre = { ...m.opts, taxRate: 0, rvCache: cache };
      const aft = { ...m.opts, rvCache: cache };
      const strategyPre = runBacktest(data, { kind: "vol", params: m.params }, pre, "Strategy");
      const strategyAfter = runBacktest(data, { kind: "vol", params: m.params }, aft, "Strategy");
      const benchPre = runBenchmarks(data, strategyPre, { ...pre, rvCache: undefined });
      const benchAfter = runBenchmarks(data, strategyAfter, { ...aft, rvCache: undefined });
      return post(m.id, { strategyPre, strategyAfter, benchPre, benchAfter });
    }
    if (m.kind === "grid") {
      const rows = gridSearch(data, m.grid, m.train, m.test, { ...m.opts, rvCache: cache }, m.objective);
      return post(m.id, { rows: rows.slice(0, 100), total: rows.length, warnings: overfitWarnings(rows, m.grid, m.objective) });
    }
    if (m.kind === "wf") {
      const r = walkForward(data, m.grid, m.trainYears, m.testYears, { ...m.opts, rvCache: cache }, m.objective);
      return post(m.id, r);
    }
  } catch (err) { post(m.id, null, (err as Error).message); }
};

function post(id: number, result: unknown, error?: string) { (self as unknown as Worker).postMessage({ id, result, error }); }
