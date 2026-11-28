import { lazy, Suspense, useEffect, useState } from "react";
import { NavLink, Navigate, Route, Routes } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import { isConfigured, supabase } from "./lib/supabase";
import { useTheme } from "./lib/util";
import { Loading } from "./components/ui";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";

const Volatility = lazy(() => import("./pages/Volatility"));
const QuantLab = lazy(() => import("./pages/QuantLab"));
const Portfolio = lazy(() => import("./pages/Portfolio"));
const Signals = lazy(() => import("./pages/Signals"));
const Settings = lazy(() => import("./pages/Settings"));

const NAV = [
  { to: "/", label: "Dashboard", he: "ראשי" },
  { to: "/volatility", label: "Volatility", he: "תנודתיות" },
  { to: "/lab", label: "Quant Lab", he: "מעבדה" },
  { to: "/portfolio", label: "Portfolio", he: "תיק" },
  { to: "/signals", label: "Signals", he: "איתותים" },
  { to: "/settings", label: "Settings", he: "הגדרות" },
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
  useEffect(() => {
    if (!isConfigured) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!isConfigured) return <SetupScreen />;
  if (session === undefined) return <Loading label="" />;
  if (!session) return <Login />;

  return (
    <div className="min-h-screen pb-20 md:pb-6">
      <header className="sticky top-0 z-20 bg-bg/90 backdrop-blur border-b border-line">
        <div className="max-w-7xl mx-auto px-4 h-12 flex items-center gap-6">
          <div className="flex items-center gap-2 font-semibold tracking-tight" dir="ltr">
            <img src="/icon.svg" className="w-5 h-5" alt="" /> Leverage Radar
          </div>
          <nav className="hidden md:flex items-center gap-1 text-sm" dir="ltr">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.to === "/"} className={({ isActive }) => `px-2.5 py-1 rounded ${isActive ? "bg-fg/10 text-fg" : "text-mute hover:text-fg"}`}>{n.label}</NavLink>
            ))}
          </nav>
          <div className="ms-auto flex items-center gap-2">
            <button onClick={toggle} className="btn px-2 py-1 text-xs" aria-label="theme">{dark ? "☀︎" : "☾"}</button>
          </div>
        </div>
      </header>
      <main className="max-w-7xl mx-auto px-3 md:px-4 py-4">
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/volatility" element={<Volatility />} />
            <Route path="/lab" element={<QuantLab />} />
            <Route path="/portfolio" element={<Portfolio />} />
            <Route path="/signals" element={<Signals />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </Suspense>
      </main>
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-20 bg-panel/95 backdrop-blur border-t border-line grid grid-cols-6" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === "/"} className={({ isActive }) => `py-2.5 text-center text-[11px] ${isActive ? "text-fg font-semibold" : "text-mute"}`}>{n.he}</NavLink>
        ))}
      </nav>
    </div>
  );
}
