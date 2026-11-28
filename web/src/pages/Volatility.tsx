import { useMemo, useState } from "react";
import type { SeriesMarker, Time } from "lightweight-charts";
import { dragQld, dragTqqq, extraDrag, leveragedLogComparison, rollingRealizedDrag, volRegime } from "@core";
import { api, latestConfigs, loadMarket } from "../lib/api";
import { fmtDate, pct, REGIME_HE, useAsync } from "../lib/util";
import { ErrorBox, Loading, Section, Segmented, Stat } from "../components/ui";
import { TimeChart, themeColor, type SeriesSpec } from "../components/Chart";

type Range = "1M" | "3M" | "1Y" | "5Y" | "ALL";
const RANGES: { value: Range; label: string }[] = [{ value: "1M", label: "1M" }, { value: "3M", label: "3M" }, { value: "1Y", label: "1Y" }, { value: "5Y", label: "5Y" }, { value: "ALL", label: "All" }];
const back = (d: string, r: Range) => { const x = new Date(d + "T00:00:00Z"); if (r === "1M") x.setUTCMonth(x.getUTCMonth() - 1); else if (r === "3M") x.setUTCMonth(x.getUTCMonth() - 3); else if (r === "1Y") x.setUTCFullYear(x.getUTCFullYear() - 1); else if (r === "5Y") x.setUTCFullYear(x.getUTCFullYear() - 5); else return "1990-01-01"; return x.toISOString().slice(0, 10); };

export default function Volatility() {
  const [range, setRange] = useState<Range>("1Y");
  const [tab, setTab] = useState<"vol" | "drag">("vol");
  const [configKey, setConfigKey] = useState<string | null>(null);
  const q = useAsync(async () => {
    const [m, vol, configs, settings] = await Promise.all([loadMarket(), api.allVol(), api.configs(), api.settings()]);
    const latest = latestConfigs(configs);
    const dailies = Object.fromEntries(await Promise.all(latest.map(async (c) => [c.key, await api.allDaily(c.id)] as const)));
    return { ...m, vol, latest, dailies, activeKey: settings?.active_strategy_key ?? "rv15_adaptive" };
  });

  const d = q.data;
  const key = configKey ?? d?.activeKey ?? "rv15_adaptive";
  const last = d?.vol[d.vol.length - 1]?.date;
  const from = last ? back(last, range) : "1990-01-01";

  const charts = useMemo(() => {
    if (!d) return null;
    const daily = d.dailies[key] ?? [];
    const inR = (t: string) => t >= from;
    const c = { fg: themeColor("--fg"), info: themeColor("--info"), up: themeColor("--up"), down: themeColor("--down"), warn: themeColor("--warn"), mute: themeColor("--mute") };
    const markers: SeriesMarker<Time>[] = daily.filter((r) => r.kind === "official" && inR(r.date)).map((r) => {
      const buy = r.target_w > r.model_w;
      return { time: r.date as Time, position: buy ? "belowBar" : "aboveBar", color: buy ? c.up : c.down, shape: buy ? "arrowUp" : "arrowDown", text: buy ? "BUY" : "SELL" };
    });
    const price: SeriesSpec[] = [{ type: "candle", data: d.bars.QQQ.filter((b) => inR(b.date)).map((b) => ({ time: b.date, open: b.open, high: b.high, low: b.low, close: b.close })), markers }];
    const zoneColor = (rv: number) => ({ low: "rgba(34,197,94,0.10)", medium: "rgba(245,158,11,0.10)", high: "rgba(239,68,68,0.13)" })[volRegime(rv)];
    const vr = d.vol.filter((r) => inR(r.date));
    const rv: SeriesSpec[] = [
      { type: "zones", data: vr.filter((r) => r.rv20 != null).map((r) => ({ time: r.date, value: 1, color: zoneColor(r.rv20!) })) },
      { type: "line", title: "RV15", color: c.fg, priceFormat: "percent", data: vr.filter((r) => r.rv15 != null).map((r) => ({ time: r.date, value: r.rv15! })),
        priceLines: [{ price: 0.2, title: "20%", color: c.up }, { price: 0.25, title: "25%", color: c.warn }, { price: 0.3, title: "30%", color: c.down }] },
      { type: "line", title: "RV20", color: c.info, lineWidth: 1, priceFormat: "percent", data: vr.filter((r) => r.rv20 != null).map((r) => ({ time: r.date, value: r.rv20! })) },
    ];
    const dr = daily.filter((r) => inR(r.date));
    const weights: SeriesSpec[] = [
      { type: "area", title: "Target TQQQ", color: c.info, step: true, priceFormat: "percent", data: dr.map((r) => ({ time: r.date, value: r.target_w })) },
      { type: "line", title: "Model TQQQ", color: c.fg, lineWidth: 1, priceFormat: "percent", data: dr.map((r) => ({ time: r.date, value: r.model_w })) },
    ];
    const lev: SeriesSpec[] = [
      { type: "line", title: "Effective", color: c.fg, priceFormat: "x", data: dr.map((r) => ({ time: r.date, value: 2 + r.model_w })), priceLines: [{ price: 2, title: "QLD" }, { price: 3, title: "TQQQ" }] },
      { type: "line", title: "Target", color: c.info, lineWidth: 1, step: true, priceFormat: "x", data: dr.map((r) => ({ time: r.date, value: 2 + r.target_w })) },
    ];
    // Drag monitor
    const md = d.data, idx = md.dates.map((t, i) => [t, i] as const).filter(([t]) => inR(t));
    const rdQ = rollingRealizedDrag(md.close.QQQ, md.close.QLD, 2, 63), rdT = rollingRealizedDrag(md.close.QQQ, md.close.TQQQ, 3, 63);
    const vmap = new Map(d.vol.map((r) => [r.date, r]));
    const theo: SeriesSpec[] = [
      { type: "line", title: "QLD", color: c.fg, priceFormat: "percent", data: vr.filter((r) => r.rv20 != null).map((r) => ({ time: r.date, value: dragQld(r.rv20!) })) },
      { type: "line", title: "TQQQ", color: c.down, priceFormat: "percent", data: vr.filter((r) => r.rv20 != null).map((r) => ({ time: r.date, value: dragTqqq(r.rv20!) })) },
      { type: "line", title: "Extra", color: c.warn, lineWidth: 1, priceFormat: "percent", data: vr.filter((r) => r.rv20 != null).map((r) => ({ time: r.date, value: extraDrag(r.rv20!) })) },
    ];
    const realized: SeriesSpec[] = [
      { type: "line", title: "QLD realized (63d)", color: c.fg, priceFormat: "percent", data: idx.filter(([, i]) => rdQ[i] != null).map(([t, i]) => ({ time: t, value: rdQ[i]! })) },
      { type: "line", title: "TQQQ realized (63d)", color: c.down, priceFormat: "percent", data: idx.filter(([, i]) => rdT[i] != null).map(([t, i]) => ({ time: t, value: rdT[i]! })) },
    ];
    const start = idx.find(([, i]) => md.close.QLD[i] > 0 && md.close.TQQQ[i] > 0)?.[1] ?? 0;
    const cq = leveragedLogComparison(md.close.QQQ, md.close.QLD, 2, start), ct = leveragedLogComparison(md.close.QQQ, md.close.TQQQ, 3, start);
    const ts = md.dates.slice(start);
    const comp: SeriesSpec[] = [
      { type: "line", title: "QLD", color: c.fg, data: ts.map((t, k) => ({ time: t, value: cq.fundIdx[k] })) },
      { type: "line", title: "2× log QQQ", color: c.fg, lineWidth: 1, data: ts.map((t, k) => ({ time: t, value: cq.benchIdx[k] })) },
      { type: "line", title: "TQQQ", color: c.down, data: ts.map((t, k) => ({ time: t, value: ct.fundIdx[k] })) },
      { type: "line", title: "3× log QQQ", color: c.down, lineWidth: 1, data: ts.map((t, k) => ({ time: t, value: ct.benchIdx[k] })) },
    ];
    const lastK = ts.length - 1;
    const periodDrag = lastK > 0 ? {
      qld: (Math.log(cq.benchIdx[lastK]) - Math.log(cq.fundIdx[lastK])) * 252 / lastK,
      tqqq: (Math.log(ct.benchIdx[lastK]) - Math.log(ct.fundIdx[lastK])) * 252 / lastK,
    } : null;
    const cur = vmap.get(last!);
    return { price, rv, weights, lev, theo, realized, comp, periodDrag, cur, rdQ: rdQ[rdQ.length - 1], rdT: rdT[rdT.length - 1] };
  }, [d, key, from, last]);

  if (q.loading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!d || !charts) return null;
  const cur = charts.cur;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 justify-between">
        <Segmented value={tab} onChange={setTab} options={[{ value: "vol", label: "Volatility" }, { value: "drag", label: "Drag Monitor" }]} />
        <div className="flex items-center gap-2">
          <select className="input w-auto text-xs" value={key} onChange={(e) => setConfigKey(e.target.value)}>
            {d.latest.map((c) => <option key={c.key} value={c.key}>{c.name} v{c.version}</option>)}
          </select>
          <Segmented value={range} onChange={setRange} options={RANGES} />
        </div>
      </div>

      {tab === "vol" ? (
        <>
          <div className="panel grid grid-cols-3 md:grid-cols-7 divide-x divide-x-reverse divide-line">
            {(["rv5", "rv10", "rv15", "rv20", "rv30", "rv60"] as const).map((k) => <Stat key={k} className="p-3" label={k.toUpperCase()} value={pct(cur?.[k])} />)}
            <Stat className="p-3" label="משטר" value={<span className="text-sm">{cur?.rv20 != null ? REGIME_HE[volRegime(cur.rv20)] : "—"}</span>} sub={fmtDate(last)} />
          </div>
          <Section title="QQQ · סימוני BUY/SELL באיתותים רשמיים"><TimeChart sync series={charts.price} height={320} /></Section>
          <Section title="RV15 / RV20 · אזורי תנודתיות (רקע לפי RV20)"><TimeChart sync series={charts.rv} height={220} /></Section>
          <div className="grid md:grid-cols-2 gap-4">
            <Section title="משקל TQQQ — יעד מול מודל"><TimeChart sync series={charts.weights} height={200} /></Section>
            <Section title="מינוף אפקטיבי"><TimeChart sync series={charts.lev} height={200} /></Section>
          </div>
        </>
      ) : (
        <>
          <div className="panel grid grid-cols-2 md:grid-cols-6 divide-x divide-x-reverse divide-line">
            <Stat className="p-3" label="שחיקה תאורטית QLD" value={pct(cur?.rv20 != null ? dragQld(cur.rv20) : null, 2)} sub="RV² (RV20)" />
            <Stat className="p-3" label="שחיקה תאורטית TQQQ" value={pct(cur?.rv20 != null ? dragTqqq(cur.rv20) : null, 2)} sub="3·RV²" />
            <Stat className="p-3" label="הפרש שחיקה" value={pct(cur?.rv20 != null ? extraDrag(cur.rv20) : null, 2)} sub="2·RV²" />
            <Stat className="p-3" label="בפועל QLD · 63 ימים" value={pct(charts.rdQ, 2)} sub="שנתי" />
            <Stat className="p-3" label="בפועל TQQQ · 63 ימים" value={pct(charts.rdT, 2)} sub="שנתי" />
            <Stat className="p-3" label="בפועל בטווח (QLD/TQQQ)" value={<span className="text-sm">{pct(charts.periodDrag?.qld, 1)} / {pct(charts.periodDrag?.tqqq, 1)}</span>} sub="שנתי, מתחילת הטווח" />
          </div>
          <div className="panel border-warn/40 px-4 py-2.5 text-xs text-mute leading-relaxed">
            Drag(L) ≈ ½·L·(L−1)·RV² ביחס לתשואת הלוג הממונפת של QQQ. השחיקה התאורטית <b>אינה תחזית להפסד בפועל</b> ואינה כוללת באופן מלא עלויות מימון, דמי ניהול, דיבידנדים וסטיות עקיבה. השחיקה בפועל = L·ln(QQQ) − ln(קרן), ולכן כוללת את כל אלה.
          </div>
          <Section title="שחיקה תאורטית שנתית (לפי RV20)"><TimeChart sync series={charts.theo} height={220} /></Section>
          <Section title="שחיקה שהתממשה בפועל — חלון מתגלגל 63 ימים, שנתי"><TimeChart sync series={charts.realized} height={220} /></Section>
          <Section title="ביצועי הקרנות מול תשואת הלוג הממונפת של QQQ (מנורמל לתחילת הטווח, סקאלה לוגריתמית)"><TimeChart sync series={charts.comp} height={260} logScale /></Section>
        </>
      )}
    </div>
  );
}
