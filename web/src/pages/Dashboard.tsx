import { useMemo } from "react";
import { Link } from "react-router-dom";
import {
  effectiveLeverage, evaluate, expectedLatestSession, isRebalanceDay, nextRebalanceDate, nextTradingDay, tradingDaysBetween, volRegime,
} from "@core";
import { api, latestConfigs, LOCAL } from "../lib/api";
import { fmtDate, fmtDateTime, pct, pp, REGIME_HE, signedPct, STATUS_EN, STATUS_HE, tone, useAsync, usd } from "../lib/util";
import { Badge, ErrorBox, Loading, Section, Stat } from "../components/ui";
import { TimeChart, themeColor } from "../components/Chart";
import { useSync } from "../lib/sync";
import { targetTqqqWeight } from "@core";

export default function Dashboard() {
  const q = useAsync(async () => {
    const [prices, vol, configs, settings, holdings, jobs] = await Promise.all([api.latestPrices(), api.recentVol(120), api.configs(), api.settings(), api.holdings(), api.jobs(10)]);
    const latest = latestConfigs(configs);
    const daily = Object.fromEntries(await Promise.all(latest.map(async (c) => [c.id, await api.recentDaily(c.id, 2)] as const)));
    return { prices, vol, configs: latest, settings, holdings, jobs, daily };
  });

  const view = useMemo(() => {
    if (!q.data) return null;
    const { prices, vol, configs, settings, holdings, jobs, daily } = q.data;
    const v = vol; // desc
    const today = v[0], yday = v[1], week = v[5];
    const active = configs.find((c) => c.key === (settings?.active_strategy_key ?? "rv15_adaptive")) ?? configs[0];
    const row = active ? daily[active.id]?.[0] : undefined;
    const expected = expectedLatestSession(new Date(), 90);
    const latestDate = today?.date ?? null;
    const stale = !latestDate || latestDate < expected;
    const band = active?.key === "rv20_conservative" ? (settings?.conservative_band ?? active.params.band) : active?.params.band ?? 0.1;
    const u = (s: string) => holdings.find((h) => h.symbol === s)?.units ?? 0;
    const qv = u("QLD") * (prices.QLD?.close ?? 0), tv = u("TQQQ") * (prices.TQQQ?.close ?? 0);
    const personal = qv + tv > 0 ? { wT: tv / (qv + tv), value: qv + tv + u("CASH") } : null;
    const actual = personal?.wT ?? row?.model_w ?? null;
    const ev = row && actual != null && active ? evaluate({ rv: row.rv, actual, params: { ...active.params, band }, isRebalanceDay: row.is_rebalance_day }) : null;
    const nextReb = latestDate && active ? (isRebalanceDay(latestDate, active.params.frequency) ? latestDate : nextRebalanceDate(nextTradingDay(latestDate), active.params.frequency)) : null;
    const daysTo = latestDate && nextReb ? tradingDaysBetween(latestDate, nextReb) : null;
    const lastJob = jobs.find((j) => (j.job === "daily-update" || j.job === "import") && j.status === "success");
    const lastFail = jobs.find((j) => j.job === "daily-update" && (j.status === "failed" || j.status === "stale"));
    const others = configs.filter((c) => c.id !== active?.id).map((c) => ({ c, r: daily[c.id]?.[0] }));
    return { prices, today, yday, week, active, row, stale, expected, band, personal, actual, ev, nextReb, daysTo, lastJob, lastFail, others, vol: [...v].reverse() };
  }, [q.data]);

  const rvChart = useMemo(() => view ? [
    { type: "line" as const, title: "RV15", color: themeColor("--fg"), priceFormat: "percent" as const, data: view.vol.filter((r) => r.rv15 != null).map((r) => ({ time: r.date, value: r.rv15! })),
      priceLines: [{ price: 0.25, title: "25%" }, { price: 0.30, title: "30%", color: themeColor("--down") }] },
    { type: "line" as const, title: "RV20", color: themeColor("--info"), lineWidth: 1 as const, priceFormat: "percent" as const, data: view.vol.filter((r) => r.rv20 != null).map((r) => ({ time: r.date, value: r.rv20! })) },
  ] : [], [view]);

  const sync = useSync();
  const live = useMemo(() => {
    const qq = sync.quotes.QQQ;
    if (!LOCAL || !view || !qq || !view.prices.QQQ || !view.active) return null;
    if (qq.date <= (view.today?.date ?? "")) return { price: qq.price, change: qq.changePct, rv: null as number | null, target: null as number | null, fetchedAt: qq.fetchedAt };
    const rets = view.vol.slice(-14).map((r) => r.ret).filter((x): x is number => x != null);
    if (rets.length < 14) return null;
    const rToday = Math.log(qq.price / view.prices.QQQ.close);
    const rv = Math.sqrt((252 / 15) * [...rets, rToday].reduce((a, x) => a + x * x, 0));
    return { price: qq.price, change: qq.changePct, rv, target: targetTqqqWeight(rv, view.active.params), fetchedAt: qq.fetchedAt };
  }, [sync.quotes, view]);
  if (q.loading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!view || !view.today) return <Section title="אין נתונים עדיין">{LOCAL
    ? <div className="text-sm text-mute space-y-3"><p>ייבא קובצי מחירים יומיים של QQQ, QLD ו־TQQQ כדי להפעיל את המערכת. כל החישובים רצים מקומית על הנתונים שתייבא.</p><Link to="/data" className="btn btn-primary">ייבוא נתונים</Link></div>
    : <p className="text-sm text-mute">הרץ את פונקציית ה־backfill כדי לטעון היסטוריה (ראה README).</p>}</Section>;
  const { prices, today, yday, week, active, row, stale, ev, actual, personal, nextReb, daysTo, band } = view;
  const qqq = prices.QQQ;
  const qqqChg = qqq?.prevClose ? qqq.close / qqq.prevClose - 1 : null;
  const regime = today.rv20 != null ? volRegime(today.rv20) : null;
  const statusTone = !ev ? "mute" : ev.status === "HOLD" ? "mute" : ev.direction === "reduce" ? "down" : "up";
  const target = row?.target_w ?? null;

  return (
    <div className="space-y-4">
      {stale && (
        <div className="panel border-warn/50 px-4 py-2.5 text-sm text-warn">
          ⚠︎ הנתונים אינם מעודכנים — הסשן האחרון במערכת {fmtDate(today.date)}, צפוי {fmtDate(view.expected)}. לא מופק איתות מסחר חדש עד לעדכון.{LOCAL && <> <Link to="/data" className="underline">ייבא נתונים עדכניים</Link></>}
        </div>
      )}

      {live && (
        <div className="panel px-4 py-2.5 text-sm flex flex-wrap gap-x-6 gap-y-1 items-center">
          <span className="text-up">● תוך־יומי</span>
          <span>QQQ <span className="num">{usd(live.price)}</span> <span className={`num ${tone(live.change)}`}>{signedPct(live.change)}</span></span>
          {live.rv != null && <span>RV15 משוער <span className="num">{pct(live.rv)}</span></span>}
          {live.target != null && <span>יעד TQQQ משוער <span className="num">{pct(live.target, 0)}</span></span>}
          <span className="text-xs text-mute">Early Warning בלבד · ההחלטה הרשמית בסגירה · עיכוב עד 15 דק׳ · {fmtDateTime(live.fetchedAt)}</span>
        </div>
      )}
      {/* Market strip */}
      <div className="panel grid grid-cols-2 md:grid-cols-6 divide-x divide-x-reverse divide-line">
        <Stat className="p-3" label="QQQ" value={usd(qqq?.close)} sub={<span className={`num ${tone(qqqChg)}`}>{signedPct(qqqChg)}</span>} />
        <Stat className="p-3" label="RV15" value={pct(today.rv15)} sub={<span className="num">1D {pp(today.rv15! - (yday?.rv15 ?? NaN))} · 1W {pp(today.rv15! - (week?.rv15 ?? NaN))}</span>} />
        <Stat className="p-3" label="RV20" value={pct(today.rv20)} sub={<span className="num">1D {pp(today.rv20! - (yday?.rv20 ?? NaN))} · 1W {pp(today.rv20! - (week?.rv20 ?? NaN))}</span>} />
        <Stat className="p-3" label="מצב תנודתיות" value={<span className={regime === "high" ? "text-down" : regime === "low" ? "text-up" : ""}>{regime ? REGIME_HE[regime].replace("תנודתיות ", "") : "—"}</span>} sub="לפי RV20: <20% / 20–30% / ≥30%" />
        <Stat className="p-3" label="RV5 / RV60" value={`${pct(today.rv5, 0)} / ${pct(today.rv60, 0)}`} sub="קצר מול ארוך" />
        <Stat className="p-3" label="עדכון אחרון" value={<span className="text-base">{fmtDate(today.date)}</span>} sub={view.lastJob ? `${LOCAL ? "ייבוא" : "ריצה"}: ${fmtDateTime(view.lastJob.finished_at)}` : "אין ריצה מוצלחת"} />
      </div>

      {/* Decision panel */}
      <div className="grid md:grid-cols-5 gap-4">
        <section className="panel md:col-span-2 p-5 flex flex-col min-w-0">
          <div className="flex items-center gap-2">
            <span className="label">סטטוס · {active?.name} v{active?.version}</span>
            {ev && (ev.kind === "official" ? <Badge tone="info">איתות רשמי לביצוע</Badge> : ev.kind === "early_warning" ? <Badge tone="warn">Early Warning · לא לביצוע</Badge> : row?.is_rebalance_day ? <Badge>בדיקה רשמית</Badge> : null)}
          </div>
          <div className={`mt-3 text-3xl md:text-4xl font-semibold tracking-tight ${stale ? "text-mute" : { mute: "text-fg", down: "text-down", up: "text-up" }[statusTone]}`} dir="ltr" style={{ textAlign: "right" }}>
            {stale ? "DATA STALE" : ev ? STATUS_EN[ev.status] : "—"}
          </div>
          <div className="text-sm mt-1">{stale ? "אין איתות חדש — ממתין לנתונים" : ev ? STATUS_HE[ev.status] : ""}</div>
          <p className="text-sm text-mute mt-4 leading-relaxed">{ev?.explanation}</p>
          <div className="mt-auto pt-4 text-xs text-mute">ההשוואה מבוססת על {personal ? "התיק האישי שלך" : "תיק המודל של האסטרטגיה"} · רצועה {pct(band, 0)} · ביצוע תאורטי בפתיחת יום המסחר הבא.</div>
        </section>

        <section className="panel md:col-span-3 p-5 min-w-0">
          <div className="grid grid-cols-2 gap-x-6 gap-y-5">
            <Stat big label="QLD רצוי" value={pct(target != null ? 1 - target : null, 0)} />
            <Stat big label="TQQQ רצוי" value={pct(target, 0)} />
            <Stat label={personal ? "TQQQ בפועל (תיק אישי)" : "TQQQ בפועל (תיק מודל)"} value={pct(actual, 1)} sub={personal ? `שווי ${usd(personal.value, 0)}` : <Link to="/portfolio" className="underline">הזן תיק אישי</Link>} />
            <Stat label="מינוף אפקטיבי" value={actual != null ? `${effectiveLeverage(actual).toFixed(2)}x` : "—"} sub={target != null ? `יעד ${effectiveLeverage(target).toFixed(2)}x` : undefined} />
            <Stat label="סטייה מהיעד" value={<span className={ev && Math.abs(ev.deviation) > band ? "text-warn" : ""}>{pp(ev?.deviation)}</span>} sub={`רצועה ±${pct(band, 0)}`} />
            <Stat label="איזון רשמי הבא" value={<span className="text-base">{fmtDate(nextReb)}</span>} sub={daysTo === 0 ? "היום — בסגירה" : daysTo != null ? `בעוד ${daysTo} ימי מסחר` : undefined} />
          </div>
          <div className="mt-5">
            <div className="flex h-2.5 rounded overflow-hidden bg-line" dir="ltr" title="Target allocation">
              <div className="bg-fg/70" style={{ width: `${(1 - (target ?? 0)) * 100}%` }} />
              <div className="bg-info" style={{ width: `${(target ?? 0) * 100}%` }} />
            </div>
            <div className="flex justify-between text-[11px] text-mute mt-1" dir="ltr"><span>QLD 2x</span><span>TQQQ 3x</span></div>
          </div>
        </section>
      </div>

      <div className="grid md:grid-cols-3 gap-4">
        <Section title="RV15 / RV20 — 6 חודשים" className="md:col-span-2" right={<Link to="/volatility" className="text-xs text-mute underline">גרפים מלאים</Link>}>
          <TimeChart series={rvChart} height={200} sync={false} />
        </Section>
        <Section title="אסטרטגיות במעקב">
          <div className="overflow-x-auto"><table className="data">
            <thead><tr><th>אסטרטגיה</th><th>RV</th><th>יעד</th><th>מודל</th><th>סטטוס</th></tr></thead>
            <tbody>
              {[{ c: active!, r: row }, ...view.others].filter((x) => x.c).map(({ c, r }) => (
                <tr key={c.id}>
                  <td className="text-xs">{c.name}{c.id === active?.id && <span className="text-mute"> · פעילה</span>}</td>
                  <td className="num">{pct(r?.rv)}</td><td className="num">{pct(r?.target_w, 0)}</td><td className="num">{pct(r?.model_w, 0)}</td>
                  <td className="text-[11px]" dir="ltr">{r ? STATUS_EN[r.status] : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {view.lastFail && view.lastFail.started_at > (view.lastJob?.started_at ?? "") && (
            <p className="text-xs text-warn mt-3">ריצה אחרונה: {view.lastFail.status} — {view.lastFail.error}</p>
          )}
        </Section>
      </div>
      <p className="text-[11px] text-mute">מערכת מחקר ואיתותים בלבד. אינה מבצעת עסקאות ואינה מהווה ייעוץ השקעות.</p>
    </div>
  );
}
