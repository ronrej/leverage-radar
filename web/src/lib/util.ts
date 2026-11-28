import { useCallback, useEffect, useState } from "react";

export const pct = (x: number | null | undefined, d = 1) => (x == null || !Number.isFinite(x) ? "—" : `${(x * 100).toFixed(d)}%`);
export const pp = (x: number | null | undefined, d = 1) => (x == null || !Number.isFinite(x) ? "—" : `${x > 0 ? "+" : ""}${(x * 100).toFixed(d)}pp`);
export const signedPct = (x: number | null | undefined, d = 2) => (x == null || !Number.isFinite(x) ? "—" : `${x > 0 ? "+" : ""}${(x * 100).toFixed(d)}%`);
export const usd = (x: number | null | undefined, d = 2) => (x == null || !Number.isFinite(x) ? "—" : x.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: d, minimumFractionDigits: d }));
export const num = (x: number | null | undefined, d = 2) => (x == null || !Number.isFinite(x) ? "—" : x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }));
export const fmtDate = (s: string | null | undefined) => (s ? new Date(s.length === 10 ? s + "T12:00:00Z" : s).toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—");
export const fmtDateTime = (s: string | null | undefined) => (s ? new Date(s).toLocaleString("he-IL", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
export const tone = (x: number | null | undefined) => (x == null || x === 0 ? "" : x > 0 ? "text-up" : "text-down");

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [state, set] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const run = useCallback(() => {
    set((s) => ({ ...s, loading: true }));
    fn().then((data) => set({ data, error: null, loading: false })).catch((e) => set({ data: null, error: e?.message ?? String(e), loading: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); }, [run]);
  return { ...state, reload: run };
}

export function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const toggle = () => {
    const d = !dark; setDark(d);
    document.documentElement.classList.toggle("dark", d);
    try { localStorage.setItem("lr-theme", d ? "dark" : "light"); } catch { /* storage unavailable */ }
    window.dispatchEvent(new Event("lr-theme"));
  };
  return { dark, toggle };
}

export const STATUS_HE: Record<string, string> = {
  HOLD: "אין צורך בפעולה", INCREASE_LEVERAGE: "הגדלת משקל TQQQ", REDUCE_LEVERAGE: "הקטנת משקל TQQQ", MONTHLY_REBALANCE: "מועד איזון רשמי",
};
export const STATUS_EN: Record<string, string> = { HOLD: "HOLD", INCREASE_LEVERAGE: "INCREASE LEVERAGE", REDUCE_LEVERAGE: "REDUCE LEVERAGE", MONTHLY_REBALANCE: "MONTHLY REBALANCE" };
export const REGIME_HE: Record<string, string> = { low: "תנודתיות נמוכה", medium: "תנודתיות בינונית", high: "תנודתיות גבוהה" };
