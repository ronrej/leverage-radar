import { useEffect, useState } from "react";
import { validateParams, type StrategyParams } from "@core";
import { api, latestConfigs, LOCAL, REPO, STATIC, type NotifPrefs, type Settings as S } from "../lib/api";
import { supabase } from "../lib/supabase";
import { pushSupported, subscribePush } from "../lib/push";
import { fmtDateTime, pct, useAsync } from "../lib/util";
import { Badge, ErrorBox, Field, Loading, NumInput, Section } from "../components/ui";

const EVENTS: [string, string][] = [
  ["rv15_cross_25", "RV15 חוצה 25%"], ["rv15_cross_30", "RV15 חוצה 30%"], ["target_shift", "שינוי משמעותי ביעד TQQQ (≥20pp)"],
  ["vol_spike", "התפרצות תנודתיות חריגה"], ["rebalance_day", "מועד האיזון החודשי"], ["portfolio_out_of_band", "התיק חורג מהרצועה במועד האיזון"], ["data_stale", "נתונים חסרים / לא מעודכנים"],
];

export default function Settings() {
  const q = useAsync(async () => { const [s, p, c, jobs, logs] = await Promise.all([api.settings(), api.prefs(), api.configs(), api.jobs(15), api.notifLogs()]); return { s, p, c, jobs, logs }; });
  const [s, setS] = useState<Partial<S>>({});
  const [p, setP] = useState<Partial<NotifPrefs>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [custom, setCustom] = useState<{ key: string; name: string; params: StrategyParams }>({ key: "custom_1", name: "Custom", params: { window: 15, lowVol: 0.25, highVol: 0.3, maxTqqq: 1, band: 0.1, frequency: "monthly" } });

  useEffect(() => { if (q.data) { setS(q.data.s ?? { active_strategy_key: "rv15_adaptive", conservative_band: 0 }); setP(q.data.p ?? { events: EVENTS.map((e) => e[0]) }); } }, [q.data]);
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(null), 3000); };
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); flash(ok); } catch (e) { flash(`שגיאה: ${(e as Error).message}`); } };

  if (q.loading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const configs = latestConfigs(q.data!.c);

  return (
    <div className="grid md:grid-cols-2 gap-4">
      {msg && <div className="md:col-span-2 panel px-4 py-2 text-sm">{msg}</div>}
      <Section title="אסטרטגיה" right={<button className="btn btn-primary text-xs" onClick={() => run(() => api.saveSettings(s), "נשמר")}>שמור</button>}>
        <div className="space-y-3">
          <Field label="אסטרטגיה פעילה" hint="כל האסטרטגיות במעקב במקביל; הפעילה קובעת את המסך הראשי וההתראות.">
            <select className="input" value={s.active_strategy_key} onChange={(e) => setS({ ...s, active_strategy_key: e.target.value })}>
              {configs.map((c) => <option key={c.key} value={c.key}>{c.name} (v{c.version})</option>)}
            </select>
          </Field>
          <Field label="רצועת אי־מסחר ל־RV20 Conservative (לתיק האישי)">
            <select className="input" value={s.conservative_band} onChange={(e) => setS({ ...s, conservative_band: +e.target.value })}>
              {[0, 0.05, 0.1, 0.15].map((b) => <option key={b} value={b}>{b === 0 ? "ללא (ברירת מחדל)" : `${b * 100} נקודות אחוז`}</option>)}
            </select>
          </Field>
          <div className="overflow-x-auto"><table className="data mt-2"><thead><tr><th>מפתח</th><th>גרסה</th><th>W</th><th>Low</th><th>High</th><th>Max</th><th>Band</th><th>Freq</th></tr></thead>
            <tbody>{q.data!.c.map((c) => <tr key={c.id}><td className="text-xs">{c.key}</td><td className="num">{c.version}</td><td className="num">{c.params.window}</td><td className="num">{pct(c.params.lowVol, 0)}</td><td className="num">{pct(c.params.highVol, 0)}</td><td className="num">{pct(c.params.maxTqqq, 0)}</td><td className="num">{pct(c.params.band, 0)}</td><td className="text-xs">{c.params.frequency}</td></tr>)}</tbody>
          </table></div>
        </div>
      </Section>

      {STATIC ? (
        <Section title="התראות Telegram" right={REPO && <a className="btn text-xs" href={`https://github.com/${REPO}/actions/workflows/daily.yml`} target="_blank" rel="noreferrer">שלח התראת בדיקה ↗</a>}>
          <div className="text-sm text-mute space-y-2 leading-relaxed">
            <p>ההתראות נשלחות אוטומטית מ־GitHub Actions לבוט ה־Telegram שלך, אחרי כל יום מסחר — גם כשהמחשב והטלפון כבויים.</p>
            <ul className="list-disc pr-5 space-y-1">
              <li>מועד האיזון החודשי (איתות רשמי או HOLD)</li>
              <li>RV15 חוצה 25% / 30%, שינוי יעד ≥20pp, התפרצות תנודתיות — מסומנים Early Warning</li>
              <li>נתונים חסרים או לא מעודכנים</li>
              <li>התיק חורג מהרצועה במועד האיזון — אם הוגדר הסוד <span className="num">HOLDINGS</span> (למשל <span className="num">QLD:300,TQQQ:400</span>)</li>
            </ul>
            <p>בדיקה: GitHub → Actions → Daily update → Run workflow → <span className="num">test-telegram</span>. אסטרטגיות להתראה: משתנה <span className="num">ALERT_STRATEGIES</span> (ברירת מחדל <span className="num">rv15_adaptive</span>).</p>
            <p>התיק האישי וההגדרות באתר נשמרים בדפדפן הזה בלבד.</p>
          </div>
        </Section>
      ) : LOCAL ? (
        <Section title="התראות ועדכון אוטומטי">
          <div className="text-sm text-mute space-y-2 leading-relaxed">
            <p>גרסת ה־Artifact רצה בדפדפן בלבד: אין לה גישת רשת לספקי נתונים ואין לה תהליך רקע, ולכן אינה מושכת נתונים אוטומטית ואינה שולחת התראות Telegram / מייל / Push.</p>
            <p>האיתותים, המצב החודשי וה־Early Warning מחושבים בכל פתיחה מהנתונים שייבאת. לעדכון יומי — ייבא CSV עדכני במסך הנתונים.</p>
            <p>לריצה אוטומטית בענן עם התראות (גם כשהמחשב והטלפון כבויים) — פרוס את גרסת Supabase מקובץ ה־ZIP (README).</p>
          </div>
        </Section>
      ) : (
      <Section title="ערוצי התראה" right={<>
        <button className="btn text-xs" onClick={() => run(() => api.testNotification(), "נשלחה התראת בדיקה")}>בדיקה</button>
        <button className="btn btn-primary text-xs" onClick={() => run(() => api.savePrefs(p), "נשמר")}>שמור</button>
      </>}>
        <div className="space-y-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!p.telegram_enabled} onChange={(e) => setP({ ...p, telegram_enabled: e.target.checked })} /> Telegram</label>
          <Field label="Telegram Chat ID" hint="שלח /start לבוט שלך, ואז קבל את ה־chat id (למשל דרך ‎@userinfobot)."><input className="input num" dir="ltr" value={p.telegram_chat_id ?? ""} onChange={(e) => setP({ ...p, telegram_chat_id: e.target.value })} /></Field>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!p.email_enabled} onChange={(e) => setP({ ...p, email_enabled: e.target.checked })} /> מייל</label>
          <Field label="כתובת מייל"><input className="input" dir="ltr" type="email" value={p.email ?? ""} onChange={(e) => setP({ ...p, email: e.target.value })} /></Field>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-2"><input type="checkbox" checked={!!p.push_enabled} onChange={(e) => setP({ ...p, push_enabled: e.target.checked })} /> Push (PWA)</label>
            <Badge>{(p.push_subscriptions as unknown[] | undefined)?.length ?? 0} מכשירים</Badge>
            <button className="btn text-xs" disabled={!pushSupported()} onClick={() => run(async () => {
              const sub = await subscribePush();
              const subs = ((p.push_subscriptions ?? []) as { endpoint: string }[]).filter((x) => x.endpoint !== sub.endpoint);
              const next = { ...p, push_enabled: true, push_subscriptions: [...subs, sub] };
              setP(next); await api.savePrefs(next);
            }, "המכשיר נרשם להתראות")}>רשום מכשיר זה</button>
          </div>
          {!pushSupported() && <p className="text-[11px] text-mute">באייפון: Safari → שיתוף → "הוסף למסך הבית", ואז פתח מהאייקון (iOS 16.4+).</p>}
          <div className="pt-2 border-t border-line">
            <div className="label mb-2">אירועים</div>
            {EVENTS.map(([k, label]) => (
              <label key={k} className="flex items-center gap-2 py-0.5"><input type="checkbox" checked={!!p.events?.includes(k)}
                onChange={(e) => setP({ ...p, events: e.target.checked ? [...(p.events ?? []), k] : (p.events ?? []).filter((x) => x !== k) })} /> {label}</label>
            ))}
            <p className="text-[11px] text-mute mt-1">התראות במהלך החודש מסומנות Early Warning. כל אירוע נשלח פעם אחת בלבד לכל ערוץ (מזהה ייחודי).</p>
          </div>
        </div>
      </Section>

      )}

      <Section title="גרסת אסטרטגיה חדשה" right={<button className="btn text-xs" disabled={validateParams(custom.params).length > 0}
        onClick={() => run(() => api.createStrategyVersion(custom.key, custom.name, custom.params).then(q.reload), "נוצרה גרסה חדשה (תתחיל במעקב מהריצה הבאה)")}>צור</button>}>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Field label="מפתח"><input className="input num" dir="ltr" value={custom.key} onChange={(e) => setCustom({ ...custom, key: e.target.value.replace(/[^a-z0-9_]/g, "") })} /></Field>
          <Field label="שם"><input className="input" value={custom.name} onChange={(e) => setCustom({ ...custom, name: e.target.value })} /></Field>
          <Field label="חלון"><NumInput value={custom.params.window} onChange={(v) => setCustom({ ...custom, params: { ...custom.params, window: Math.round(v) } })} /></Field>
          <Field label="Band (pp)"><NumInput value={custom.params.band * 100} onChange={(v) => setCustom({ ...custom, params: { ...custom.params, band: v / 100 } })} /></Field>
          <Field label="Low %"><NumInput value={custom.params.lowVol * 100} step={0.5} onChange={(v) => setCustom({ ...custom, params: { ...custom.params, lowVol: v / 100 } })} /></Field>
          <Field label="High %"><NumInput value={custom.params.highVol * 100} step={0.5} onChange={(v) => setCustom({ ...custom, params: { ...custom.params, highVol: v / 100 } })} /></Field>
          <Field label="Max TQQQ %"><NumInput value={custom.params.maxTqqq * 100} step={5} onChange={(v) => setCustom({ ...custom, params: { ...custom.params, maxTqqq: v / 100 } })} /></Field>
        </div>
        <p className="text-[11px] text-mute mt-2">גרסאות אינן ניתנות לעריכה. אותו מפתח עם פרמטרים חדשים יוצר גרסה עוקבת; איתותים קודמים נשמרים כפי שהם.</p>
      </Section>

      <Section title="סטטוס מערכת" right={!LOCAL && <button className="btn text-xs" onClick={() => supabase.auth.signOut()}>התנתק</button>}>
        <div className="overflow-x-auto max-h-72"><table className="data">
          <thead><tr><th>משימה</th><th>סשן</th><th>סטטוס</th><th>ניסיון</th><th>התחלה</th><th>שגיאה</th></tr></thead>
          <tbody>{q.data!.jobs.map((j) => (
            <tr key={j.id}><td className="text-xs">{j.job}</td><td className="num">{j.session_date ?? "—"}</td>
              <td><Badge tone={j.status === "success" ? "up" : j.status === "failed" ? "down" : j.status === "stale" ? "warn" : "mute"}>{j.status}</Badge></td>
              <td className="num">{j.attempts}</td><td className="num text-xs">{fmtDateTime(j.started_at)}</td><td className="text-xs text-down max-w-[16rem] truncate" title={j.error ?? ""}>{j.error ?? ""}</td></tr>))}
          </tbody>
        </table></div>
        <div className="label mt-4 mb-1">התראות אחרונות</div>
        <div className="overflow-x-auto max-h-48"><table className="data"><tbody>
          {q.data!.logs.map((l) => <tr key={l.id}><td className="num text-xs">{fmtDateTime(l.created_at)}</td><td className="text-xs">{l.channel}</td><td className="text-xs">{l.title}</td><td><Badge tone={l.status === "sent" ? "up" : l.status === "failed" ? "down" : "mute"}>{l.status}</Badge></td></tr>)}
        </tbody></table></div>
      </Section>
    </div>
  );
}
