import { useEffect, useState } from "react";
import { isTradingDay, tradingDaysBetween, expectedLatestSession, type Bar, type Sym } from "@core";
import { api, ARTIFACT, loadMarket, REPO } from "../lib/api";
import { invalidate } from "../lib/localApi";
import * as store from "../lib/store";
import { guessSymbol, parseCsv } from "../lib/csv";
import { fmtDate, fmtDateTime, useAsync } from "../lib/util";
import { Badge, Section } from "../components/ui";
import { runSync, startLive, stopLive, useSync } from "../lib/sync";

const SYMS: Sym[] = ["QQQ", "QLD", "TQQQ", "SPY"];
interface Pending { name: string; sym: Sym | ""; bars: Bar[]; format: string; hasAdj: boolean; skipped: number; issues: string[]; error?: string }

function check(bars: Bar[]): string[] {
  const out: string[] = []; let gaps = 0, weird = 0;
  for (let i = 1; i < bars.length; i++) {
    if (tradingDaysBetween(bars[i - 1].date, bars[i].date) > 1) gaps++;
    if (Math.abs(Math.log(bars[i].adjClose / bars[i - 1].adjClose)) > 0.6) weird++;
  }
  const nonTrading = bars.filter((b) => !isTradingDay(b.date)).length;
  if (gaps) out.push(`${gaps} פערים בימי מסחר`);
  if (weird) out.push(`${weird} קפיצות חריגות (פיצול לא מותאם?)`);
  if (nonTrading) out.push(`${nonTrading} שורות בימים שאינם ימי מסחר`);
  return out;
}

export default function Data({ onChange }: { onChange?: () => void }) {
  const cov = useAsync(async () => {
    const [{ bars }, persistent, imports] = await Promise.all([loadMarket(), store.persistent(), api.jobs(10)]);
    return { bars, persistent, imports };
  });
  const [pending, setPending] = useState<Pending[]>([]);
  const [paste, setPaste] = useState({ text: "", sym: "QQQ" as Sym });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState<Sym | null>(null);
  const [drag, setDrag] = useState(false);

  useEffect(() => { if (msg) { const t = setTimeout(() => setMsg(null), 5000); return () => clearTimeout(t); } }, [msg]);

  const addText = (name: string, text: string, sym?: Sym) => {
    try {
      const r = parseCsv(text);
      setPending((p) => [...p, { name, sym: sym ?? guessSymbol(name) ?? "", ...r, issues: check(r.bars) }]);
    } catch (e) { setPending((p) => [...p, { name, sym: "", bars: [], format: "?", hasAdj: false, skipped: 0, issues: [], error: (e as Error).message }]); }
  };
  const onFiles = async (files: FileList | File[]) => { for (const f of Array.from(files)) addText(f.name, await f.text()); };

  const commit = async (replace: boolean) => {
    setBusy(true);
    try {
      const ready = pending.filter((p) => p.sym && p.bars.length && !p.error);
      const details: Record<string, unknown> = {};
      for (const p of ready) {
        const total = await store.savePrices(p.sym as Sym, p.bars, replace);
        details[p.sym] = { file: p.name, rows: p.bars.length, total, from: p.bars[0].date, to: p.bars[p.bars.length - 1].date, adj: p.hasAdj };
      }
      invalidate();
      const { bars } = await loadMarket(true);
      await api.logImport?.({ session: bars.QQQ[bars.QQQ.length - 1]?.date ?? "", details });
      setPending([]); setMsg(`נשמרו ${ready.length} קבצים.`); cov.reload(); onChange?.();
    } catch (e) { setMsg(`שגיאה: ${(e as Error).message}`); } finally { setBusy(false); }
  };

  const sync = useSync();
  useEffect(() => { cov.reload(); }, [sync.dataVersion]); // eslint-disable-line
  const expected = expectedLatestSession(new Date(), 90);
  const b = cov.data?.bars;
  const ready = pending.filter((p) => p.sym && p.bars.length && !p.error).length;

  return (
    <div className="space-y-4">
      {msg && <div className="panel px-4 py-2 text-sm">{msg}</div>}
      {!ARTIFACT && (
        <Section title="עדכון אוטומטי · GitHub Actions" right={REPO && <a className="btn text-xs" href={`https://github.com/${REPO}/actions/workflows/daily.yml`} target="_blank" rel="noreferrer">הרצה ידנית ↗</a>}>
          <p className="text-sm text-mute leading-relaxed">כל יום מסחר, אחרי הסגירה בארה״ב, תהליך בענן של GitHub מושך נתונים (Tiingo / Yahoo / Stooq), מאמת אותם, מחשב תנודתיות, יעדים ואיתותים, שולח התראות Telegram ומעדכן את האתר — גם כשהמחשב והטלפון כבויים. הנתונים כאן לקריאה בלבד.</p>
        </Section>
      )}
      {ARTIFACT && <>
      <Section title="עדכון אוטומטי · Alpha Vantage" right={<>
        <button className="btn btn-primary text-xs" disabled={sync.phase === "syncing" || sync.phase === "checking"} onClick={() => runSync(true)}>{sync.phase === "syncing" || sync.phase === "checking" ? "מסנכרן…" : "עדכן עכשיו"}</button>
      </>}>
        <div className="grid md:grid-cols-3 gap-4 text-sm">
          <div>
            <div className="label">מצב</div>
            <div className={`mt-1 ${sync.phase === "error" ? "text-warn" : ""}`}>{sync.message ?? (sync.phase === "idle" ? "ממתין לחיבור…" : "—")}</div>
            <div className="text-xs text-mute mt-1">סנכרון אחרון: {fmtDateTime(sync.lastSync)}</div>
            {sync.errorKind === "not_connected" || sync.errorKind === "auth" || sync.errorKind === "denied" ? <div className="text-xs text-mute mt-1">claude.ai → Settings → Connectors</div> : null}
          </div>
          <div>
            <div className="label">ציטוט תוך־יומי</div>
            <label className="flex items-center gap-2 mt-1">
              <input type="checkbox" checked={sync.live} onChange={(e) => (e.target.checked ? startLive() : stopLive())} /> עדכון כל 5 דקות בשעות המסחר
            </label>
            <div className={`text-xs mt-1 ${sync.quoteStatus === "premium" || sync.quoteStatus === "error" ? "text-warn" : "text-mute"}`}>{sync.quoteMessage ?? "כבוי"}</div>
          </div>
          <div className="text-xs text-mute leading-relaxed">
            בכל פתיחה, אם חסר יום מסחר, נמשכים 100 הימים האחרונים של QQQ / QLD / TQQQ (ו־SPY אם קיים) וממוזגים להיסטוריה. מפתח חינמי: עד ~25 בקשות ביום (4 לכל סנכרון), מחירים לא מותאמים — מיושרים אוטומטית להיסטוריה המותאמת. היסטוריה מלאה ל־Quant Lab: ייבוא CSV חד־פעמי למטה.
          </div>
        </div>
      </Section>

      <Section title="נתוני שוק" right={ARTIFACT && cov.data && (cov.data.persistent ? <Badge tone="up">נשמר באחסון הפרטי שלך</Badge> : <Badge tone="warn">זיכרון בלבד — לא יישמר</Badge>)}>
        {ARTIFACT && <p className="text-sm text-mute leading-relaxed">
          בגרסת ה־Artifact כל החישובים רצים בדפדפן על קובצי מחירים יומיים שאתה מייבא — אין כאן נתונים מומצאים. נדרשים QQQ, QLD ו־TQQQ (SPY להשוואה). עדכון יומי: ייבא שוב קובץ עדכני — השורות ימוזגו לפי תאריך.
        </p>}
        <div className="overflow-x-auto mt-4"><table className="data">
          <thead><tr><th>נכס</th><th>שורות</th><th>מ־</th><th>עד</th><th>מצב</th>{ARTIFACT && <><th>הורדה (Stooq)</th><th></th></>}</tr></thead>
          <tbody>{SYMS.map((s) => {
            const list = b?.[s] ?? [], last = list[list.length - 1]?.date;
            return (
              <tr key={s}>
                <td className="font-medium">{s}</td><td className="num">{list.length.toLocaleString("en-US")}</td>
                <td className="num">{list[0]?.date ?? "—"}</td><td className="num">{last ?? "—"}</td>
                <td>{!list.length ? <Badge tone={s === "SPY" ? "mute" : "down"}>{s === "SPY" ? "אופציונלי" : "חסר"}</Badge> : last! < expected ? <Badge tone="warn">לא מעודכן</Badge> : <Badge tone="up">עדכני</Badge>}</td>
                {ARTIFACT && <><td><a className="text-xs underline text-mute" href={`https://stooq.com/q/d/l/?s=${s.toLowerCase()}.us&i=d`} target="_blank" rel="noreferrer">{s.toLowerCase()}_us_d.csv</a></td>
                <td>{list.length > 0 && (confirmClear === s
                  ? <span className="flex gap-1"><button className="btn text-xs text-down" onClick={async () => { await store.clearSymbol(s); invalidate(); setConfirmClear(null); cov.reload(); onChange?.(); }}>מחק</button><button className="btn text-xs" onClick={() => setConfirmClear(null)}>ביטול</button></span>
                  : <button className="btn text-xs" onClick={() => setConfirmClear(s)}>נקה</button>)}</td></>}
              </tr>);
          })}</tbody>
        </table></div>
        {ARTIFACT && <p className="text-[11px] text-mute mt-2">
          פורמטים נתמכים: Yahoo (עם Adj Close), Tiingo, Stooq, Nasdaq.com, ייצוא IBKR או כל CSV עם Date/Open/High/Low/Close. כשיש Adj Close הוא משמש לתשואות ולתנודתיות; אחרת Close — ודא שהמחירים מותאמים לפיצולים. הסשן הצפוי האחרון: <span className="num">{expected}</span>.
        </p>}
      </Section>

      </>}
      {ARTIFACT && <Section title="ייבוא קבצים">
        <label onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); onFiles(e.dataTransfer.files); }}
          className={`block border border-dashed rounded-lg p-8 text-center cursor-pointer ${drag ? "border-fg bg-fg/5" : "border-line"}`}>
          <input type="file" accept=".csv,.txt,text/csv" multiple className="hidden" onChange={(e) => e.target.files && onFiles(e.target.files)} />
          <div className="text-sm">גרור לכאן קובצי CSV או לחץ לבחירה</div>
          <div className="text-xs text-mute mt-1">הנכס מזוהה לפי שם הקובץ (qqq / qld / tqqq / spy); ניתן לשנות ידנית</div>
        </label>
        <details className="mt-3">
          <summary className="text-sm text-mute cursor-pointer">או הדבק טקסט CSV</summary>
          <div className="mt-2 space-y-2">
            <textarea className="input num h-32 text-xs" dir="ltr" placeholder="Date,Open,High,Low,Close,Adj Close,Volume" value={paste.text} onChange={(e) => setPaste({ ...paste, text: e.target.value })} />
            <div className="flex gap-2">
              <select className="input w-auto" value={paste.sym} onChange={(e) => setPaste({ ...paste, sym: e.target.value as Sym })}>{SYMS.map((s) => <option key={s}>{s}</option>)}</select>
              <button className="btn" disabled={!paste.text.trim()} onClick={() => { addText(`pasted-${paste.sym}`, paste.text, paste.sym); setPaste({ ...paste, text: "" }); }}>הוסף</button>
            </div>
          </div>
        </details>

        {pending.length > 0 && (
          <div className="mt-4">
            <div className="overflow-x-auto"><table className="data">
              <thead><tr><th>קובץ</th><th>נכס</th><th>פורמט</th><th>שורות</th><th>טווח</th><th>בדיקות</th><th></th></tr></thead>
              <tbody>{pending.map((p, i) => (
                <tr key={i}>
                  <td className="text-xs max-w-[12rem] truncate" title={p.name}>{p.name}</td>
                  <td><select className="input w-auto py-0.5 text-xs" value={p.sym} onChange={(e) => setPending(pending.map((x, k) => (k === i ? { ...x, sym: e.target.value as Sym } : x)))}>
                    <option value="">בחר…</option>{SYMS.map((s) => <option key={s}>{s}</option>)}</select></td>
                  <td className="text-xs">{p.format}{p.hasAdj && <span className="text-up"> · Adj</span>}</td>
                  <td className="num">{p.bars.length}{p.skipped > 0 && <span className="text-mute"> (−{p.skipped})</span>}</td>
                  <td className="num text-xs">{p.bars.length ? `${p.bars[0].date} → ${p.bars[p.bars.length - 1].date}` : "—"}</td>
                  <td className="text-xs">{p.error ? <span className="text-down">{p.error}</span> : p.issues.length ? <span className="text-warn">{p.issues.join(" · ")}</span> : <span className="text-up">תקין</span>}</td>
                  <td><button className="btn text-xs" onClick={() => setPending(pending.filter((_, k) => k !== i))}>הסר</button></td>
                </tr>))}
              </tbody>
            </table></div>
            <div className="flex flex-wrap gap-2 mt-3">
              <button className="btn btn-primary" disabled={busy || !ready} onClick={() => commit(false)}>{busy ? "שומר…" : `מזג ${ready} קבצים`}</button>
              <button className="btn" disabled={busy || !ready} onClick={() => commit(true)}>החלף היסטוריה קיימת</button>
            </div>
          </div>
        )}
      </Section>}

      {cov.data && cov.data.imports.length > 0 && (
        <Section title={ARTIFACT ? "ייבואים אחרונים" : "ריצות אחרונות"}>
          <div className="overflow-x-auto"><table className="data"><tbody>
            {cov.data.imports.map((j) => <tr key={j.id}><td className="num text-xs">{fmtDateTime(j.started_at)}</td><td className="text-xs">{ARTIFACT ? "עד " : "סשן "}{fmtDate(j.session_date)}</td>{!ARTIFACT && <td><Badge tone={j.status === "success" ? "up" : j.status === "failed" ? "down" : j.status === "stale" ? "warn" : "mute"}>{j.status}</Badge></td>}
              <td className="text-xs text-mute">{!ARTIFACT ? (j.error ?? "") : Object.entries(j.details).map(([k, v]) => `${k}: ${String((v as { rows: unknown }).rows)}`).join(" · ")}</td></tr>)}
          </tbody></table></div>
        </Section>
      )}
    </div>
  );
}
