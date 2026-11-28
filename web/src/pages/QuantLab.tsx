import { useEffect, useMemo, useRef, useState } from "react";
import {
  CONSERVATIVE, PRIMARY, validateParams,
  type BacktestOptions, type BacktestResult, type Frequency, type GridRow, type GridSpec, type Metrics, type Objective, type StrategyParams, type WalkForwardResult,
} from "@core";
import { api, loadMarket } from "../lib/api";
import { fmtDate, num, pct, tone, useAsync, usd } from "../lib/util";
import { Badge, ErrorBox, Field, Loading, NumInput, Section, Segmented } from "../components/ui";
import { TimeChart, themeColor, type SeriesSpec } from "../components/Chart";
import type { WorkerReq } from "../workers/backtest.worker";

type DistOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
function useWorker() {
  const w = useRef<Worker | null>(null);
  const pending = useRef(new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>());
  const seq = useRef(0);
  useEffect(() => {
    w.current = new Worker(new URL("../workers/backtest.worker.ts", import.meta.url), { type: "module" });
    w.current.onmessage = (e) => { const p = pending.current.get(e.data.id); if (!p) return; pending.current.delete(e.data.id); e.data.error ? p.rej(new Error(e.data.error)) : p.res(e.data.result); };
    return () => w.current?.terminate();
  }, []);
  return <T,>(msg: DistOmit<WorkerReq, "id">) => new Promise<T>((res, rej) => { const id = ++seq.current; pending.current.set(id, { res: res as (v: unknown) => void, rej }); w.current!.postMessage({ ...msg, id }); });
}

const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean).map(Number).filter(Number.isFinite);
const COLS: { k: keyof Metrics; label: string; f: (v: number) => string; good?: 1 | -1 }[] = [
  { k: "cagr", label: "CAGR", f: (v) => pct(v), good: 1 }, { k: "vol", label: "Vol", f: (v) => pct(v) },
  { k: "sharpe", label: "Sharpe", f: (v) => num(v) }, { k: "sortino", label: "Sortino", f: (v) => num(v) }, { k: "calmar", label: "Calmar", f: (v) => num(v) },
  { k: "maxDrawdown", label: "Max DD", f: (v) => pct(v) }, { k: "beta", label: "Beta", f: (v) => num(v) }, { k: "alpha", label: "Alpha", f: (v) => pct(v) },
  { k: "turnover", label: "Turnover", f: (v) => `${num(v, 2)}x` }, { k: "tradesPerYear", label: "פעולות/שנה", f: (v) => num(v, 1) },
  { k: "avgLeverage", label: "מינוף ממוצע", f: (v) => `${num(v)}x` }, { k: "afterTaxCagr", label: "CAGR נטו (מימוש)", f: (v) => pct(v) },
  { k: "finalValue", label: "שווי סופי", f: (v) => usd(v, 0) },
];

function MetricsTable({ rows }: { rows: { label: string; m: Metrics; strong?: boolean }[] }) {
  return (
    <div className="overflow-x-auto"><table className="data">
      <thead><tr><th>תיק</th>{COLS.map((c) => <th key={c.k}>{c.label}</th>)}</tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.label} className={r.strong ? "font-semibold" : ""}>
          <td className="text-xs text-right"><span dir="ltr">{r.label}</span></td>
          {COLS.map((c) => <td key={c.k} className={`num ${c.k === "cagr" || c.k === "alpha" ? tone(r.m[c.k] as number) : ""}`}>{c.f(r.m[c.k] as number)}</td>)}
        </tr>))}
      </tbody>
    </table></div>
  );
}

export default function QuantLab() {
  const market = useAsync(() => loadMarket());
  const call = useWorker();
  const [ready, setReady] = useState(false);
  const [p, setP] = useState<StrategyParams>(PRIMARY.params);
  const [o, setO] = useState({ costBps: 5, taxRate: 0.25, rf: 0.02, start: "2010-03-01", end: "" });
  const [res, setRes] = useState<{ strategyPre: BacktestResult; strategyAfter: BacktestResult; benchPre: BacktestResult[]; benchAfter: BacktestResult[] } | null>(null);
  const [taxView, setTaxView] = useState<"pre" | "after">("pre");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [g, setG] = useState({ windows: "10,15,20,30", lowVols: "0.20,0.22,0.25", highVols: "0.28,0.30,0.35", maxTqqqs: "0.5,1", bands: "0,0.1", trainEnd: "2018-12-31", testStart: "2019-01-01", objective: "sharpe" as Objective, trainYears: 4, testYears: 1 });
  const [grid, setGrid] = useState<{ rows: GridRow[]; total: number; warnings: string[] } | null>(null);
  const [wf, setWf] = useState<WalkForwardResult | null>(null);

  useEffect(() => { if (market.data) call({ kind: "init", data: market.data.data }).then(() => setReady(true)); }, [market.data]); // eslint-disable-line
  const avail = useMemo(() => {
    if (!market.data) return null;
    const d = market.data.data; const i = d.close.TQQQ.findIndex((x) => x > 0);
    return i < 0 ? null : { from: d.dates[i], to: d.dates[d.dates.length - 1] };
  }, [market.data]);

  const opts = (): BacktestOptions => ({ costBps: o.costBps, taxRate: o.taxRate, rf: o.rf, start: o.start || undefined, end: o.end || undefined });
  const errs = validateParams(p);
  const run = async () => {
    setErr(null); setBusy("backtest");
    try { setRes(await call({ kind: "backtest", params: p, opts: opts() })); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const gridSpec = (): GridSpec => ({ windows: list(g.windows).map(Math.round), lowVols: list(g.lowVols), highVols: list(g.highVols), maxTqqqs: list(g.maxTqqqs), bands: list(g.bands), frequency: p.frequency });
  const runGrid = async () => {
    setErr(null); setBusy("grid");
    try { setGrid(await call({ kind: "grid", grid: gridSpec(), train: { start: o.start, end: g.trainEnd }, test: { start: g.testStart, end: o.end || "2999-12-31" }, opts: opts(), objective: g.objective })); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const runWf = async () => {
    setErr(null); setBusy("wf");
    try { setWf(await call({ kind: "wf", grid: gridSpec(), trainYears: g.trainYears, testYears: g.testYears, opts: opts(), objective: g.objective })); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const save = async () => {
    if (!res) return;
    const name = prompt("שם לבק־טסט:", `W${p.window} ${pct(p.lowVol, 0)}–${pct(p.highVol, 0)} max${pct(p.maxTqqq, 0)}`); if (!name) return;
    await api.saveBacktest({ name, config: { params: p, options: o }, metrics: { pre: res.strategyPre.metrics, after: res.strategyAfter.metrics },
      benchmarks: res.benchPre.map((b) => ({ label: b.label, metrics: b.metrics })), data_start: res.strategyPre.metrics.start, data_end: res.strategyPre.metrics.end });
    alert("נשמר");
  };

  const view = res ? (taxView === "pre" ? { s: res.strategyPre, b: res.benchPre } : { s: res.strategyAfter, b: res.benchAfter }) : null;
  const charts = useMemo(() => {
    if (!view) return null;
    const palette = [themeColor("--fg"), themeColor("--info"), themeColor("--down"), themeColor("--warn"), themeColor("--mute")];
    const pick = [view.s, ...view.b.filter((b) => ["QQQ Buy & Hold", "100% QLD", "100% TQQQ"].includes(b.label) || b.label.startsWith("Passive"))];
    const eq: SeriesSpec[] = pick.map((r, k) => ({ type: "line", title: r.label, color: palette[k % palette.length], lineWidth: k === 0 ? 2 : 1, priceFormat: "usd0", data: r.dates.map((t, i) => ({ time: t, value: r.equity[i] })) }));
    const ddOf = (r: BacktestResult) => { let pk = 0; return r.dates.map((t, i) => { pk = Math.max(pk, r.equity[i]); return { time: t, value: r.equity[i] / pk - 1 }; }); };
    const dd: SeriesSpec[] = [view.s, view.b.find((b) => b.label === "100% TQQQ")!, view.b.find((b) => b.label === "QQQ Buy & Hold")!].filter(Boolean).map((r, k) => ({ type: k === 0 ? "area" : "line", title: r.label, color: [themeColor("--down"), themeColor("--mute"), themeColor("--info")][k], lineWidth: 1, priceFormat: "percent", data: ddOf(r) }));
    const roll: SeriesSpec[] = [view.s, view.b.find((b) => b.label === "QQQ Buy & Hold")!].map((r, k) => ({ type: "line", title: r.label, color: palette[k], lineWidth: 1, priceFormat: "percent", data: r.rolling12m.map((x) => ({ time: x.date, value: x.ret })) }));
    const lev: SeriesSpec[] = [{ type: "line", title: "Leverage", color: palette[0], priceFormat: "x", data: view.s.dates.map((t, i) => ({ time: t, value: view.s.leverage[i] })) }];
    return { eq, dd, roll, lev };
  }, [view]);

  if (market.loading) return <Loading label="טוען היסטוריית מחירים…" />;
  if (market.error) return <ErrorBox error={market.error} />;
  if (!avail) return <Section title="Quant Lab"><p className="text-sm text-mute">אין נתוני TQQQ במסד. הרץ backfill.</p></Section>;

  const annualRows = view ? (() => {
    const names = ["QQQ Buy & Hold", "100% QLD", "100% TQQQ"];
    const series = [view.s, ...names.map((n) => view.b.find((b) => b.label === n)!)];
    return view.s.annual.map((a) => ({ year: a.year, vals: series.map((s) => s.annual.find((x) => x.year === a.year)?.ret ?? null) }));
  })() : [];

  return (
    <div className="space-y-4">
      <div className="text-xs text-mute">כל התוצאות מחושבות בדפדפן מנתוני שוק אמיתיים שבמסד (מחירים מותאמים לפיצולים ודיבידנדים). טווח זמין: <span className="num">{avail.from} → {avail.to}</span>. ביצוע בפתיחת היום שלאחר ההחלטה; ימי איזון לפי לוח המסחר — ללא Look-Ahead.</div>
      <Section title="פרמטרים" right={<>
        <button className="btn text-xs" onClick={() => setP(PRIMARY.params)}>RV15 Adaptive</button>
        <button className="btn text-xs" onClick={() => setP(CONSERVATIVE.params)}>RV20 Conservative</button>
      </>}>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          <Field label="חלון תנודתיות (ימים)"><NumInput value={p.window} min={5} max={120} onChange={(v) => setP({ ...p, window: Math.round(v) })} /></Field>
          <Field label="סף מינוף מקסימלי" hint="RV שמתחתיו משקל TQQQ מקסימלי"><NumInput value={+(p.lowVol * 100).toFixed(2)} step={0.5} suffix="%" onChange={(v) => setP({ ...p, lowVol: v / 100 })} /></Field>
          <Field label="סף יציאה מ־TQQQ"><NumInput value={+(p.highVol * 100).toFixed(2)} step={0.5} suffix="%" onChange={(v) => setP({ ...p, highVol: v / 100 })} /></Field>
          <Field label="משקל TQQQ מקסימלי"><NumInput value={+(p.maxTqqq * 100).toFixed(1)} step={5} suffix="%" onChange={(v) => setP({ ...p, maxTqqq: v / 100 })} /></Field>
          <Field label="רצועת אי־מסחר"><NumInput value={+(p.band * 100).toFixed(1)} step={1} suffix="pp" onChange={(v) => setP({ ...p, band: v / 100 })} /></Field>
          <Field label="תדירות איזון">
            <select className="input" value={p.frequency} onChange={(e) => setP({ ...p, frequency: e.target.value as Frequency })}>
              <option value="daily">יומי</option><option value="weekly">שבועי</option><option value="monthly">חודשי</option><option value="quarterly">רבעוני</option>
            </select>
          </Field>
          <Field label="עלות מסחר (bps לצד)"><NumInput value={o.costBps} step={1} onChange={(v) => setO({ ...o, costBps: v })} /></Field>
          <Field label="מס רווחי הון"><NumInput value={+(o.taxRate * 100).toFixed(1)} step={1} suffix="%" onChange={(v) => setO({ ...o, taxRate: v / 100 })} /></Field>
          <Field label="ריבית חסרת סיכון"><NumInput value={+(o.rf * 100).toFixed(2)} step={0.25} suffix="%" onChange={(v) => setO({ ...o, rf: v / 100 })} /></Field>
          <Field label="מתאריך"><input type="date" className="input num" value={o.start} onChange={(e) => setO({ ...o, start: e.target.value })} /></Field>
          <Field label="עד תאריך"><input type="date" className="input num" value={o.end} onChange={(e) => setO({ ...o, end: e.target.value })} /></Field>
          <div className="flex items-end gap-2">
            <button className="btn btn-primary flex-1" disabled={!ready || !!busy || errs.length > 0} onClick={run}>{busy === "backtest" ? "מחשב…" : "הרץ בק־טסט"}</button>
          </div>
        </div>
        {errs.length > 0 && <div className="text-xs text-down mt-2">{errs.join(" · ")}</div>}
        <div className="text-[11px] text-mute mt-2 num">w_TQQQ = {p.maxTqqq} × clamp(({p.highVol} − RV{p.window}) / {(p.highVol - p.lowVol).toFixed(3)}, 0, 1)</div>
      </Section>
      {err && <ErrorBox error={err} />}

      {view && charts && (
        <>
          <Section title={`תוצאות · ${fmtDate(view.s.metrics.start)} – ${fmtDate(view.s.metrics.end)} · ${num(view.s.metrics.years, 1)} שנים`} right={<>
            <Segmented value={taxView} onChange={setTaxView} options={[{ value: "pre", label: "לפני מס" }, { value: "after", label: "אחרי מס" }]} />
            <button className="btn text-xs" onClick={save}>שמור</button>
          </>}>
            <MetricsTable rows={[{ label: "האסטרטגיה", m: view.s.metrics, strong: true }, ...view.b.map((b) => ({ label: b.label, m: b.metrics }))]} />
            <p className="text-[11px] text-mute mt-2">{taxView === "after" ? `אחרי מס: מס ${pct(o.taxRate, 0)} על רווחים ממומשים בכל איזון, עם קיזוז הפסדים. "CAGR נטו (מימוש)" כולל מס על מימוש סופי. תיקי השוואה (Buy & Hold) ממוסים רק במימוש.` : "לפני מס. עלויות מסחר כלולות."} Beta/Alpha מול QQQ. Turnover חד־צדדי שנתי.</p>
          </Section>
          <Section title="צמיחת הון (סקאלה לוגריתמית)"><TimeChart series={charts.eq} height={300} logScale /></Section>
          <div className="grid md:grid-cols-2 gap-4">
            <Section title="Drawdown"><TimeChart series={charts.dd} height={200} /></Section>
            <Section title="תשואה מתגלגלת 12 חודשים"><TimeChart series={charts.roll} height={200} /></Section>
          </div>
          <div className="grid md:grid-cols-2 gap-4">
            <Section title="ביצועים שנתיים">
              <div className="overflow-x-auto max-h-80"><table className="data">
                <thead><tr><th>שנה</th><th>אסטרטגיה</th><th>QQQ</th><th>QLD</th><th>TQQQ</th></tr></thead>
                <tbody>{annualRows.map((r) => <tr key={r.year}><td className="num">{r.year}</td>{r.vals.map((v, k) => <td key={k} className={`num ${tone(v)}`}>{pct(v)}</td>)}</tr>)}</tbody>
              </table></div>
            </Section>
            <Section title={`פעולות (${view.s.metrics.trades})`}>
              <div className="overflow-x-auto max-h-80"><table className="data">
                <thead><tr><th>החלטה</th><th>ביצוע</th><th>RV</th><th>מ־</th><th>ל־</th><th>עלות</th><th>מס</th></tr></thead>
                <tbody>{view.s.trades.filter((t) => t.side !== "INIT").slice().reverse().map((t) => (
                  <tr key={t.decisionDate}><td className="num">{t.decisionDate}</td><td className="num">{t.execDate}</td><td className="num">{pct(t.rv)}</td>
                    <td className="num">{pct(t.fromW, 0)}</td><td className={`num ${t.toW > t.fromW ? "text-up" : "text-down"}`}>{pct(t.toW, 0)}</td><td className="num">{usd(t.cost, 0)}</td><td className="num">{usd(t.tax, 0)}</td></tr>))}
                </tbody>
              </table></div>
            </Section>
          </div>
        </>
      )}

      <Section title="Grid Search · Walk-Forward Optimization">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <Field label="חלונות"><input className="input num" value={g.windows} onChange={(e) => setG({ ...g, windows: e.target.value })} /></Field>
          <Field label="סף מינוף מקס׳ (עשרוני)"><input className="input num" value={g.lowVols} onChange={(e) => setG({ ...g, lowVols: e.target.value })} /></Field>
          <Field label="סף יציאה (עשרוני)"><input className="input num" value={g.highVols} onChange={(e) => setG({ ...g, highVols: e.target.value })} /></Field>
          <Field label="משקל TQQQ מקס׳"><input className="input num" value={g.maxTqqqs} onChange={(e) => setG({ ...g, maxTqqqs: e.target.value })} /></Field>
          <Field label="רצועות"><input className="input num" value={g.bands} onChange={(e) => setG({ ...g, bands: e.target.value })} /></Field>
          <Field label="סוף אימון"><input type="date" className="input num" value={g.trainEnd} onChange={(e) => setG({ ...g, trainEnd: e.target.value })} /></Field>
          <Field label="תחילת בדיקה"><input type="date" className="input num" value={g.testStart} onChange={(e) => setG({ ...g, testStart: e.target.value })} /></Field>
          <Field label="יעד אופטימיזציה">
            <select className="input" value={g.objective} onChange={(e) => setG({ ...g, objective: e.target.value as Objective })}>
              <option value="sharpe">Sharpe</option><option value="sortino">Sortino</option><option value="calmar">Calmar</option><option value="cagr">CAGR</option>
            </select>
          </Field>
          <Field label="WF: שנות אימון / בדיקה">
            <div className="flex gap-2"><NumInput value={g.trainYears} min={1} onChange={(v) => setG({ ...g, trainYears: Math.round(v) })} /><NumInput value={g.testYears} min={1} onChange={(v) => setG({ ...g, testYears: Math.round(v) })} /></div>
          </Field>
          <div className="flex items-end gap-2">
            <button className="btn flex-1" disabled={!ready || !!busy} onClick={runGrid}>{busy === "grid" ? "…" : "Grid"}</button>
            <button className="btn flex-1" disabled={!ready || !!busy} onClick={runWf}>{busy === "wf" ? "…" : "Walk-Fwd"}</button>
          </div>
        </div>
        <p className="text-[11px] text-mute mt-2">קומבינציות: <span className="num">{list(g.windows).length * list(g.lowVols).length * list(g.highVols).length * list(g.maxTqqqs).length * list(g.bands).length}</span> · תדירות לפי הפרמטרים למעלה · עלויות ומס לפי ההגדרות.</p>

        {grid && (
          <div className="mt-4 space-y-3">
            {grid.warnings.length > 0 && <div className="panel border-warn/50 p-3 text-xs text-warn space-y-1"><div className="font-semibold">אזהרות Overfitting</div>{grid.warnings.map((w) => <div key={w}>• {w}</div>)}</div>}
            <div className="overflow-x-auto max-h-96"><table className="data">
              <thead><tr><th>#</th><th>W</th><th>Low</th><th>High</th><th>Max</th><th>Band</th><th>Train CAGR</th><th>Train Sharpe</th><th>Train MDD</th><th>Test CAGR</th><th>Test Sharpe</th><th>Test MDD</th></tr></thead>
              <tbody>{grid.rows.slice(0, 40).map((r, i) => (
                <tr key={i} className="cursor-pointer hover:bg-fg/5" onClick={() => setP(r.params)} title="טען לפרמטרים">
                  <td className="num">{i + 1}</td><td className="num">{r.params.window}</td><td className="num">{pct(r.params.lowVol, 0)}</td><td className="num">{pct(r.params.highVol, 0)}</td><td className="num">{pct(r.params.maxTqqq, 0)}</td><td className="num">{pct(r.params.band, 0)}</td>
                  <td className="num">{pct(r.train.cagr)}</td><td className="num">{num(r.train.sharpe)}</td><td className="num">{pct(r.train.maxDrawdown)}</td>
                  <td className={`num ${tone(r.test?.cagr)}`}>{pct(r.test?.cagr)}</td><td className="num">{num(r.test?.sharpe)}</td><td className="num">{pct(r.test?.maxDrawdown)}</td>
                </tr>))}
              </tbody>
            </table></div>
            <p className="text-[11px] text-mute">מדורג לפי ביצועי תקופת האימון בלבד; תקופת הבדיקה לא שימשה לבחירה. לחיצה על שורה טוענת את הפרמטרים.</p>
          </div>
        )}
        {wf && (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge>OOS CAGR {pct(wf.metrics.cagr)}</Badge><Badge>Sharpe {num(wf.metrics.sharpe)}</Badge><Badge>MDD {pct(wf.metrics.maxDrawdown)}</Badge><Badge>{wf.folds.length} folds</Badge>
            </div>
            <TimeChart height={220} logScale series={[{ type: "line", title: "Walk-forward OOS", color: themeColor("--fg"), priceFormat: "usd0", data: wf.dates.map((t, i) => ({ time: t, value: wf.equity[i] })) }]} />
            <div className="overflow-x-auto"><table className="data">
              <thead><tr><th>אימון</th><th>בדיקה</th><th>נבחר (W/Low/High/Max/Band)</th><th>Train Sharpe</th><th>Test CAGR</th><th>Test Sharpe</th><th>Test MDD</th></tr></thead>
              <tbody>{wf.folds.map((f) => (
                <tr key={f.testStart}><td className="num">{f.trainStart.slice(0, 4)}–{f.trainEnd.slice(0, 4)}</td><td className="num">{f.testStart} → {f.testEnd}</td>
                  <td className="num">{f.chosen.window}/{pct(f.chosen.lowVol, 0)}/{pct(f.chosen.highVol, 0)}/{pct(f.chosen.maxTqqq, 0)}/{pct(f.chosen.band, 0)}</td>
                  <td className="num">{num(f.train.sharpe)}</td><td className={`num ${tone(f.test.cagr)}`}>{pct(f.test.cagr)}</td><td className="num">{num(f.test.sharpe)}</td><td className="num">{pct(f.test.maxDrawdown)}</td></tr>))}
              </tbody>
            </table></div>
            <p className="text-[11px] text-mute">כל תקופת בדיקה משתמשת בפרמטרים שנבחרו רק על נתוני האימון שקדמו לה; העקומה משרשרת את תקופות הבדיקה בלבד (Out-of-Sample).</p>
          </div>
        )}
      </Section>
    </div>
  );
}
