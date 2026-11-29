import { lazy, Suspense, useEffect, useState } from "react";
import { NavLink, Navigate, Route, Routes } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import { isConfigured, supabase } from "./lib/supabase";
import { useTheme } from "./lib/util";
import { Loading } from "./components/ui";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import { ARTIFACT, LOCAL, STATIC } from "./lib/api";
import { bootSync, useSync } from "./lib/sync";

const Volatility = lazy(() => import("./pages/Volatility"));
const QuantLab = lazy(() => import("./pages/QuantLab"));
const Portfolio = lazy(() => import("./pages/Portfolio"));
const Signals = lazy(() => import("./pages/Signals"));
const Settings = lazy(() => import("./pages/Settings"));
const Data = lazy(() => import("./pages/Data"));

const ICON = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#0b0d10"/><circle cx="256" cy="256" r="150" fill="none" stroke="#2a3038" stroke-width="18"/><circle cx="256" cy="256" r="80" fill="none" stroke="#2a3038" stroke-width="18"/><path d="M256 256 L380 150" stroke="#e8eaed" stroke-width="22" stroke-linecap="round"/><circle cx="256" cy="256" r="20" fill="#e8eaed"/><path d="M110 330 L190 300 L250 340 L330 250 L402 280" fill="none" stroke="#22c55e" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/></svg>`);

const NAV = [
  { to: "/", label: "Dashboard", he: "ראשי" },
  { to: "/volatility", label: "Volatility", he: "תנודתיות" },
  { to: "/lab", label: "Quant Lab", he: "מעבדה" },
  { to: "/portfolio", label: "Portfolio", he: "תיק" },
  { to: "/signals", label: "Signals", he: "איתותים" },
  { to: "/settings", label: "Settings", he: "הגדרות" },
  ...(LOCAL ? [{ to: "/data", label: "Data", he: "נתונים" }] : []),
];

function SetupScreen() {
  return (
    <div className="max-w-xl mx-auto p-6 mt-16 panel">
      <h1 className="text-lg font-semibold">Leverage Radar — נדרשת הגדרה</h1>
      <p className="text-sm text-mute mt-2">חסרים משתני סביבה. צור קובץ <code className="num">web/.env.local</code> עם:</p>
      <pre className="num text-xs bg-bg border border-line rounded p-3 mt-3 text-left">VITE_SUPABASE_URL=...{"\n"}VITE_SUPABASE_ANON_KEY=...{"\n"}VITE_VAPID_PUBLIC_KEY=...</pre>
      <p className="text-sm text-mute mt-3">הוראות מלאות ב־README.</p>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const { dark, toggle } = useTheme();
  const sync = useSync();
  useEffect(() => { if (ARTIFACT) bootSync(); }, []);
  useEffect(() => {
    if (LOCAL || !isConfigured) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!LOCAL) {
    if (!isConfigured) return <SetupScreen />;
    if (session === undefined) return <Loading label="" />;
    if (!session) return <Login />;
  }

  return (
    <div className="min-h-screen pb-20 md:pb-6">
      <header className="sticky top-0 z-20 bg-bg/90 backdrop-blur border-b border-line">
        <div className="max-w-7xl mx-auto px-4 h-12 flex items-center gap-6">
          <div className="flex items-center gap-2 font-semibold tracking-tight" dir="ltr">
            <img src={ICON} className="w-5 h-5" alt="" /> Leverage Radar
          </div>
          <nav className="hidden md:flex items-center gap-1 text-sm" dir="ltr">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.to === "/"} className={({ isActive }) => `px-2.5 py-1 rounded ${isActive ? "bg-fg/10 text-fg" : "text-mute hover:text-fg"}`}>{n.label}</NavLink>
            ))}
          </nav>
          <div className="ms-auto flex items-center gap-2">
            {STATIC && <NavLink to="/data" className="text-[11px] border border-line rounded px-1.5 py-0.5 text-mute">GitHub · Telegram</NavLink>}
            {ARTIFACT && (
              <NavLink to="/data" className={`text-[11px] border rounded px-1.5 py-0.5 ${sync.phase === "error" ? "border-warn/50 text-warn" : "border-line text-mute"}`} title={sync.message ?? ""}>
                {sync.phase === "checking" || sync.phase === "syncing" ? "Alpha Vantage · מסנכרן…" : sync.phase === "error" ? "Alpha Vantage · שגיאה" : sync.live && sync.quoteStatus === "ok" ? "● חי" : "Alpha Vantage"}
              </NavLink>
            )}
            <button onClick={toggle} className="btn px-2 py-1 text-xs" aria-label="theme">{dark ? "☀︎" : "☾"}</button>
          </div>
        </div>
      </header>
      <main className="max-w-7xl mx-auto px-3 md:px-4 py-4">
        <Suspense fallback={<Loading />}>
          <Routes key={sync.dataVersion}>
            <Route path="/" element={<Dashboard />} />
            <Route path="/volatility" element={<Volatility />} />
            <Route path="/lab" element={<QuantLab />} />
            <Route path="/portfolio" element={<Portfolio />} />
            <Route path="/signals" element={<Signals />} />
            <Route path="/settings" element={<Settings />} />
            {LOCAL && <Route path="/data" element={<Data />} />}
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </Suspense>
      </main>
      <nav className={`md:hidden fixed bottom-0 inset-x-0 z-20 bg-panel/95 backdrop-blur border-t border-line grid ${LOCAL ? "grid-cols-7" : "grid-cols-6"}`} style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === "/"} className={({ isActive }) => `py-2.5 text-center text-[11px] ${isActive ? "text-fg font-semibold" : "text-mute"}`}>{n.he}</NavLink>
        ))}
      </nav>
    </div>
  );
}
