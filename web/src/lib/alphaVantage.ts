// Alpha Vantage via the viewer's claude.ai connector (artifact `mcp` capability).
// Free key: TIME_SERIES_DAILY compact = last 100 sessions, raw (unadjusted) OHLC; ~25 req/day, 1 req/s.
// Premium-only: outputsize=full, DAILY_ADJUSTED, delayed/realtime GLOBAL_QUOTE.
import { expectedLatestSession, isTradingDay, nyClock, closeMinutes, type Bar, type Sym } from "@core";
import { parseCsv } from "./csv";
import * as store from "./store";

export const AV_SERVER = "Alpha Vantage MCP Server";
type CallRes = { payload?: unknown; content?: { type: string; text?: string }[] };
type Mcp = { callTool(s: string, t: string, i?: unknown, o?: unknown): Promise<CallRes> };
type McpErr = { code?: string; message?: string; retryable?: boolean; result?: CallRes };

let mcpP: Promise<Mcp | null> | null = null;
export function getMcp() {
  if (!mcpP) mcpP = (async () => {
    const c = (window as unknown as { claude?: { use(n: string): Promise<unknown> } }).claude;
    if (!c?.use) return null;
    return (await Promise.race([c.use("mcp"), new Promise((r) => setTimeout(() => r(null), 10000))])) as Mcp | null;
  })().catch(() => null);
  return mcpP;
}

export class AvError extends Error {
  constructor(public kind: "premium" | "rate_limit" | "auth" | "not_connected" | "denied" | "unavailable" | "other", message: string) { super(message); }
}

function classify(msg: string): AvError {
  if (/premium/i.test(msg) || /not yet entitled/i.test(msg)) return new AvError("premium", "דורש מנוי Premium של Alpha Vantage");
  if (/per second|25 requests|requests per day|sparingly|rate/i.test(msg)) return new AvError("rate_limit", "מגבלת הבקשות של Alpha Vantage (בערך 25 ביום, 1 בשנייה) — נסה מאוחר יותר");
  return new AvError("other", msg.slice(0, 200));
}

function textOf(r: CallRes | undefined): string | null {
  if (!r) return null;
  if (typeof r.payload === "string") return r.payload;
  const t = r.content?.find((c) => c.type === "text")?.text;
  return t ?? null;
}

async function call(tool: string, input: Record<string, unknown>): Promise<CallRes> {
  const mcp = await getMcp();
  if (!mcp) throw new AvError("unavailable", "חיבור לקונקטורים אינו זמין בתצוגה זו");
  try {
    const r = await mcp.callTool(AV_SERVER, tool, input, { cache: false });
    const p = r.payload as { error?: { message?: string } } | undefined;
    if (p && typeof p === "object" && p.error) throw classify(p.error.message ?? "error");
    const t = textOf(r);
    if (t && /^\s*\{\s*"(error|Note|Information)"/.test(t)) {
      try { const j = JSON.parse(t); throw classify(j.error?.message ?? j.Note ?? j.Information ?? t); } catch (e) { if (e instanceof AvError) throw e; }
    }
    return r;
  } catch (e) {
    if (e instanceof AvError) throw e;
    const err = e as McpErr;
    switch (err.code) {
      case "needs_reauth": throw new AvError("auth", "יש להתחבר מחדש ל־Alpha Vantage בהגדרות הקונקטורים של claude.ai");
      case "server_not_connected": case "server_not_found": throw new AvError("not_connected", "הוסף את Alpha Vantage MCP Server בהגדרות הקונקטורים של claude.ai");
      case "not_in_manifest": case "blocked_by_policy": case "approval_required": case "consent_required": throw new AvError("denied", "הגישה ל־Alpha Vantage לא אושרה לעמוד זה");
      case "tool_error": { const t = textOf(err.result); throw classify(t ?? err.message ?? "tool error"); }
      case "server_unavailable": case "upstream_error": throw new AvError("unavailable", "Alpha Vantage אינו זמין כרגע");
      default: throw new AvError("other", err.message ?? String(e));
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fetchDaily(sym: Sym): Promise<Bar[]> {
  const r = await call("TIME_SERIES_DAILY", { symbol: sym, outputsize: "compact", datatype: "csv" });
  const t = textOf(r);
  if (!t) throw new AvError("other", "תשובה ריקה");
  return parseCsv(t).bars;
}

export interface Quote { sym: Sym; price: number; date: string; changePct: number | null; fetchedAt: string }
export async function fetchQuote(sym: Sym): Promise<Quote> {
  const r = await call("GLOBAL_QUOTE", { symbol: sym, datatype: "json", entitlement: "delayed" });
  let p = r.payload as Record<string, Record<string, string>> | string | undefined;
  if (typeof p === "string") { try { p = JSON.parse(p); } catch { /* not json */ } }
  const q = typeof p === "object" && p ? (p["Global Quote"] ?? p["Global Quote - DATA DELAYED BY 15 MINUTES"]) : undefined;
  const price = q ? parseFloat(q["05. price"]) : NaN;
  if (!q || !Number.isFinite(price)) throw new AvError("other", "פורמט ציטוט לא צפוי");
  return { sym, price, date: q["07. latest trading day"], changePct: q["10. change percent"] ? parseFloat(q["10. change percent"]) / 100 : null, fetchedAt: new Date().toISOString() };
}

// ---------------- sync orchestration ----------------
export interface AvState { lastSync?: string; lastError?: string; lastErrorKind?: string; live?: boolean; quotesPremium?: boolean | null; perSymbol?: Record<string, string> }
export const getState = () => store.getJSON<AvState>("av", {});
export const setState = async (s: Partial<AvState>) => store.setJSON("av", { ...(await getState()), ...s });

/** Align raw AV closes to an already-stored adjusted series so the join adds no artificial jump. */
function adjustFactor(stored: Bar[], fresh: Bar[]) {
  const m = new Map(stored.map((b) => [b.date, b]));
  const ratios = fresh.map((b) => m.get(b.date)).filter((s): s is Bar => !!s && s.close > 0).map((s) => s.adjClose / s.close);
  if (!ratios.length) return 1;
  ratios.sort((a, b) => a - b);
  return ratios[Math.floor(ratios.length / 2)];
}

export interface SyncResult { status: "updated" | "fresh" | "skipped"; symbols: Record<string, string>; latest?: string }

export async function syncDaily(opts: { force?: boolean } = {}): Promise<SyncResult> {
  const prices = await store.loadPrices();
  const expected = expectedLatestSession(new Date(), 90);
  const core: Sym[] = ["QQQ", "QLD", "TQQQ"];
  const latest = (s: Sym) => prices[s][prices[s].length - 1]?.date ?? "";
  const st = await getState();
  if (!opts.force) {
    if (core.every((s) => latest(s) >= expected)) return { status: "fresh", symbols: {}, latest: latest("QQQ") };
    if (st.lastSync && Date.now() - Date.parse(st.lastSync) < 60 * 60 * 1000) return { status: "skipped", symbols: {} }; // protect the daily quota
  }
  const syms: Sym[] = opts.force || prices.SPY.length ? [...core, "SPY"] : core;
  const result: Record<string, string> = {};
  let firstErr: AvError | null = null;
  for (let i = 0; i < syms.length; i++) {
    const s = syms[i];
    if (i) await sleep(1300);
    try {
      const raw = await fetchDaily(s);
      // unadjusted series: refuse a window that contains a split-sized jump
      const jump = raw.some((b, k) => k > 0 && Math.abs(Math.log(b.close / raw[k - 1].close)) > 0.4);
      if (jump) { result[s] = "פיצול בחלון — נדרש קובץ מותאם"; continue; }
      const k = adjustFactor(prices[s], raw);
      const bars = raw.map((b) => ({ ...b, adjClose: b.close * k }));
      await store.savePrices(s, bars, false);
      result[s] = `${bars.length} ימים עד ${bars[bars.length - 1]?.date}`;
    } catch (e) {
      const err = e instanceof AvError ? e : new AvError("other", String(e));
      result[s] = err.message; firstErr ??= err;
      if (["rate_limit", "auth", "not_connected", "denied", "unavailable"].includes(err.kind)) break;
    }
  }
  const okCount = Object.values(result).filter((v) => v.includes("ימים")).length;
  await setState({ lastSync: new Date().toISOString(), lastError: firstErr?.message, lastErrorKind: firstErr?.kind, perSymbol: result });
  if (!okCount && firstErr) throw firstErr;
  return { status: "updated", symbols: result, latest: (await store.loadPrices()).QQQ.at(-1)?.date };
}

export function marketOpenNow(now = new Date()) {
  const { date, minutes } = nyClock(now);
  return isTradingDay(date) && minutes >= 9 * 60 + 30 && minutes < closeMinutes(date);
}
