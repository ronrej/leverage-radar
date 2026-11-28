import { useState } from "react";
import { supabase } from "../lib/supabase";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"password" | "magic" | "signup">("password");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      if (mode === "magic") {
        const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin } });
        if (error) throw error; setMsg("נשלח קישור התחברות למייל.");
      } else if (mode === "signup") {
        const { error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: location.origin } });
        if (error) throw error; setMsg("החשבון נוצר. אשר את כתובת המייל ואז התחבר.");
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (err) { setMsg((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <form onSubmit={submit} className="panel w-full max-w-sm p-6 space-y-4">
        <div dir="ltr" className="flex items-center gap-2 font-semibold"><img src="/icon.svg" className="w-6 h-6" alt="" /> Leverage Radar</div>
        <p className="text-sm text-mute">מערכת מחקר ומעקב לניהול מינוף QLD/TQQQ. אינה מבצעת עסקאות.</p>
        <input className="input" type="email" required dir="ltr" placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        {mode !== "magic" && <input className="input" type="password" required minLength={8} dir="ltr" placeholder="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} />}
        <button className="btn btn-primary w-full" disabled={busy}>{mode === "magic" ? "שלח קישור" : mode === "signup" ? "הרשמה" : "התחברות"}</button>
        <div className="flex justify-between text-xs text-mute">
          <button type="button" onClick={() => setMode(mode === "magic" ? "password" : "magic")}>{mode === "magic" ? "התחברות עם סיסמה" : "קישור קסם למייל"}</button>
          <button type="button" onClick={() => setMode(mode === "signup" ? "password" : "signup")}>{mode === "signup" ? "יש לי חשבון" : "יצירת חשבון"}</button>
        </div>
        {msg && <div className="text-sm text-mute">{msg}</div>}
      </form>
    </div>
  );
}
