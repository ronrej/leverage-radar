// Global sync state for artifact mode (Alpha Vantage daily sync + optional live quotes).
import { useSyncExternalStore } from "react";
import type { Sym } from "@core";
import { AvError, fetchQuote, getState, marketOpenNow, setState, syncDaily, type Quote } from "./alphaVantage";
import { invalidate, localApi } from "./localApi";

export interface SyncSnapshot {
  phase: "idle" | "checking" | "syncing" | "done" | "error";
  message: string | null;
  errorKind: string | null;
  lastSync: string | null;
  dataVersion: number;
  live: boolean;
  quoteStatus: "off" | "closed" | "ok" | "premium" | "error";
  quoteMessage: string | null;
  quotes: Partial<Record<Sym, Quote>>;
}

let snap: SyncSnapshot = { phase: "idle", message: null, errorKind: null, lastSync: null, dataVersion: 0, live: false, quoteStatus: "off", quoteMessage: null, quotes: {} };
const subs = new Set<() => void>();
const set = (p: Partial<SyncSnapshot>) => { snap = { ...snap, ...p }; subs.forEach((f) => f()); };
export const useSync = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => snap);

let running = false;
export async function runSync(force = false) {
  if (running) return; running = true;
  set({ phase: force ? "syncing" : "checking", message: null, errorKind: null });
  try {
    const r = await syncDaily({ force });
    const st = await getState();
    if (r.status === "updated") {
      await localApi.logImport({ session: r.latest ?? "", details: Object.fromEntries(Object.entries(r.symbols).map(([k, v]) => [k, { rows: v }])) });
      invalidate(); set({ dataVersion: snap.dataVersion + 1 });
    }
    set({ phase: "done", lastSync: st.lastSync ?? null, message: r.status === "fresh" ? "הנתונים מעודכנים" : r.status === "skipped" ? "סונכרן לאחרונה — חוסך מכסת בקשות" : `עודכן עד ${r.latest ?? ""}` });
  } catch (e) {
    const err = e instanceof AvError ? e : new AvError("other", String(e));
    set({ phase: "error", message: err.message, errorKind: err.kind });
  } finally { running = false; }
}

let timer: ReturnType<typeof setInterval> | null = null;
async function pollQuotes() {
  if (!marketOpenNow()) { set({ quoteStatus: "closed", quoteMessage: "השוק סגור — מוצג מחיר הסגירה האחרון" }); return; }
  const out: Partial<Record<Sym, Quote>> = {};
  for (const s of ["QQQ", "QLD", "TQQQ"] as Sym[]) {
    try { out[s] = await fetchQuote(s); await new Promise((r) => setTimeout(r, 1300)); }
    catch (e) {
      const err = e instanceof AvError ? e : new AvError("other", String(e));
      if (err.kind === "premium") { await setState({ quotesPremium: true }); stopLive(); set({ quoteStatus: "premium", quoteMessage: "ציטוטים תוך־יומיים דורשים מנוי Premium של Alpha Vantage" }); return; }
      set({ quoteStatus: "error", quoteMessage: err.message }); return;
    }
  }
  set({ quotes: out, quoteStatus: "ok", quoteMessage: "ציטוט בעיכוב של עד 15 דקות" });
}
export async function startLive(save = true) {
  if (save) await setState({ live: true, quotesPremium: null });
  set({ live: true });
  if (timer) clearInterval(timer);
  await pollQuotes();
  if (snap.live) timer = setInterval(pollQuotes, 5 * 60 * 1000);
}
export async function stopLive(save = true) {
  if (timer) clearInterval(timer); timer = null;
  set({ live: false, quotes: {}, quoteStatus: snap.quoteStatus === "premium" ? "premium" : "off" });
  if (save) await setState({ live: false });
}

export async function bootSync() {
  const st = await getState();
  set({ lastSync: st.lastSync ?? null, live: !!st.live });
  await runSync(false);
  if (st.live && !st.quotesPremium) startLive(false);
  else if (st.quotesPremium) set({ quoteStatus: "premium", quoteMessage: "ציטוטים תוך־יומיים דורשים מנוי Premium של Alpha Vantage" });
}
