import { useEffect, useMemo, useState } from "react";
import { computeRebalance, effectiveLeverage } from "@core";
import { api, latestConfigs } from "../lib/api";
import { num, pct, pp, tone, useAsync, usd } from "../lib/util";
import { Badge, ErrorBox, Field, Loading, NumInput, Section, Stat } from "../components/ui";

export default function Portfolio() {
  const q = useAsync(async () => {
    const [prices, holdings, configs, settings] = await Promise.all([api.latestPrices(), api.holdings(), api.configs(), api.settings()]);
    const latest = latestConfigs(configs);
    const active = latest.find((c) => c.key === (settings?.active_strategy_key ?? "rv15_adaptive")) ?? latest[0];
    const daily = active ? (await api.recentDaily(active.id, 1))[0] : undefined;
    return { prices, holdings, active, daily, settings };
  });
  const tx = useAsync(() => api.transactions());
  const [f, setF] = useState({ qldUnits: 0, tqqqUnits: 0, cash: 0, qldCost: 0, tqqqCost: 0, qldPrice: 0, tqqqPrice: 0, taxRate: 25, commission: 1, commissionBps: 0, deployCash: false, wholeUnits: true, force: false });
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    if (!q.data) return;
    const h = (s: string) => q.data!.holdings.find((x) => x.symbol === s);
    setF((x) => ({ ...x, qldUnits: h("QLD")?.units ?? 0, tqqqUnits: h("TQQQ")?.units ?? 0, cash: h("CASH")?.units ?? 0,
      qldCost: h("QLD")?.cost_basis ?? 0, tqqqCost: h("TQQQ")?.cost_basis ?? 0,
      qldPrice: +(q.data!.prices.QLD?.close ?? 0).toFixed(2), tqqqPrice: +(q.data!.prices.TQQQ?.close ?? 0).toFixed(2) }));
  }, [q.data]);

  const band = q.data?.active?.key === "rv20_conservative" ? (q.data?.settings?.conservative_band ?? 0) : q.data?.active?.params.band ?? 0.1;
  const target = q.data?.daily?.target_w ?? null;
  const r = useMemo(() => target == null || !(f.qldPrice > 0 && f.tqqqPrice > 0) ? null : computeRebalance({
    qldUnits: f.qldUnits || 0, tqqqUnits: f.tqqqUnits || 0, cash: f.cash || 0, qldPrice: f.qldPrice, tqqqPrice: f.tqqqPrice,
    qldCostBasis: f.qldCost || 0, tqqqCostBasis: f.tqqqCost || 0, taxRate: (f.taxRate || 0) / 100, commissionPerTrade: f.commission || 0, commissionBps: f.commissionBps || 0,
    targetTqqq: target, band, deployCash: f.deployCash, wholeUnits: f.wholeUnits, force: f.force,
  }), [f, target, band]);

  const save = async () => {
    await api.saveHoldings([{ symbol: "QLD", units: f.qldUnits || 0, cost_basis: f.qldCost || 0 }, { symbol: "TQQQ", units: f.tqqqUnits || 0, cost_basis: f.tqqqCost || 0 }, { symbol: "CASH", units: f.cash || 0, cost_basis: 0 }]);
    setSaved("נשמר"); setTimeout(() => setSaved(null), 2000);
  };
  const recordTrades = async () => {
    if (!r?.needsAction) return;
    if (!confirm("לרשום את הפעולות כעסקאות שבוצעו ולעדכן את האחזקות?")) return;
    const today = new Date().toISOString().slice(0, 10);
    for (const t of r.trades.filter((x) => x.side !== "NONE"))
      await api.addTransaction({ trade_date: today, symbol: t.symbol, side: t.side, units: t.units, price: t.symbol === "QLD" ? f.qldPrice : f.tqqqPrice, commission: t.commission, tax: t.tax, note: "rebalance" });
    // update cost basis with average-cost method
    const nb = (units: number, cost: number, t?: { side: string; units: number; notional: number }) => !t || t.side === "NONE" ? cost : t.side === "BUY" ? cost + t.notional : units > 0 ? cost * (1 - t.units / units) : 0;
    const tq = r.trades.find((x) => x.symbol === "QLD"), tt = r.trades.find((x) => x.symbol === "TQQQ");
    const next = { ...f, qldUnits: r.after.qldUnits, tqqqUnits: r.after.tqqqUnits, cash: +r.after.cash.toFixed(2), qldCost: nb(f.qldUnits, f.qldCost, tq), tqqqCost: nb(f.tqqqUnits, f.tqqqCost, tt) };
    setF(next);
    await api.saveHoldings([{ symbol: "QLD", units: next.qldUnits, cost_basis: next.qldCost }, { symbol: "TQQQ", units: next.tqqqUnits, cost_basis: next.tqqqCost }, { symbol: "CASH", units: next.cash, cost_basis: 0 }]);
    tx.reload();
  };

  if (q.loading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const set = (k: keyof typeof f) => (v: number) => setF({ ...f, [k]: v });

  return (
    <div className="grid md:grid-cols-5 gap-4 [&>*]:min-w-0">
      <Section title="אחזקות" className="md:col-span-2" right={<button className="btn btn-primary text-xs" onClick={save}>{saved ?? "שמור"}</button>}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="יחידות QLD"><NumInput value={f.qldUnits} onChange={set("qldUnits")} /></Field>
          <Field label="יחידות TQQQ"><NumInput value={f.tqqqUnits} onChange={set("tqqqUnits")} /></Field>
          <Field label="עלות מקורית QLD ($)" hint={f.qldUnits ? `ממוצע ${usd(f.qldCost / f.qldUnits)}` : undefined}><NumInput value={f.qldCost} onChange={set("qldCost")} /></Field>
          <Field label="עלות מקורית TQQQ ($)" hint={f.tqqqUnits ? `ממוצע ${usd(f.tqqqCost / f.tqqqUnits)}` : undefined}><NumInput value={f.tqqqCost} onChange={set("tqqqCost")} /></Field>
          <Field label="מחיר קנייה ממוצע QLD"><NumInput value={f.qldUnits ? +(f.qldCost / f.qldUnits).toFixed(4) : 0} onChange={(v) => setF({ ...f, qldCost: v * (f.qldUnits || 0) })} /></Field>
          <Field label="מחיר קנייה ממוצע TQQQ"><NumInput value={f.tqqqUnits ? +(f.tqqqCost / f.tqqqUnits).toFixed(4) : 0} onChange={(v) => setF({ ...f, tqqqCost: v * (f.tqqqUnits || 0) })} /></Field>
          <Field label="יתרת מזומן ($)"><NumInput value={f.cash} onChange={set("cash")} /></Field>
          <Field label="שיעור מס משוער"><NumInput value={f.taxRate} suffix="%" onChange={set("taxRate")} /></Field>
          <Field label="עמלה לפקודה ($)"><NumInput value={f.commission} step={0.5} onChange={set("commission")} /></Field>
          <Field label="עמלה משתנה (bps)"><NumInput value={f.commissionBps} onChange={set("commissionBps")} /></Field>
          <Field label="מחיר QLD" hint="סגירה אחרונה; ניתן לעדכן"><NumInput value={f.qldPrice} step={0.01} onChange={set("qldPrice")} /></Field>
          <Field label="מחיר TQQQ"><NumInput value={f.tqqqPrice} step={0.01} onChange={set("tqqqPrice")} /></Field>
        </div>
        <div className="flex flex-wrap gap-4 mt-4 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.deployCash} onChange={(e) => setF({ ...f, deployCash: e.target.checked })} /> השקע מזומן</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.wholeUnits} onChange={(e) => setF({ ...f, wholeUnits: e.target.checked })} /> יחידות שלמות</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.force} onChange={(e) => setF({ ...f, force: e.target.checked })} /> חשב גם בתוך הרצועה</label>
        </div>
      </Section>

      <div className="md:col-span-3 space-y-4 min-w-0">
        <Section title={`תוצאה · ${q.data?.active?.name ?? ""}`} right={r && (r.needsAction ? <Badge tone="warn">נדרשת פעולה</Badge> : <Badge tone="up">אין צורך בפעולה</Badge>)}>
          {!r ? <p className="text-sm text-mute">חסרים מחיר או יעד.</p> : (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <Stat label="שווי התיק" value={usd(r.value, 0)} />
                <Stat label="QLD / TQQQ / מזומן" value={<span className="text-sm">{pct(r.weights.qld, 0)} / {pct(r.weights.tqqq, 0)} / {pct(r.weights.cash, 0)}</span>} />
                <Stat label="TQQQ מתוך הממונף · יעד" value={<span>{pct(r.tqqqWeightInvested, 1)} · {pct(target, 0)}</span>} />
                <Stat label="סטייה / רצועה" value={<span className={r.needsAction ? "text-warn" : ""}>{pp(r.deviation)} / ±{pct(band, 0)}</span>} />
              </div>
              {!r.needsAction ? (
                <div className="mt-5 py-6 text-center border border-line rounded-md">
                  <div className="text-2xl font-semibold" dir="ltr">NO ACTION</div>
                  <div className="text-sm text-mute mt-1">{r.message}</div>
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto mt-5"><table className="data">
                    <thead><tr><th>קרן</th><th>פעולה</th><th>יחידות</th><th>סכום</th><th>רווח ממומש</th><th>מס משוער</th><th>עמלה</th></tr></thead>
                    <tbody>{r.trades.map((t) => (
                      <tr key={t.symbol}><td>{t.symbol}</td><td className={t.side === "BUY" ? "text-up" : t.side === "SELL" ? "text-down" : "text-mute"}>{t.side}</td>
                        <td className="num">{num(t.units, f.wholeUnits ? 0 : 4)}</td><td className="num">{usd(t.notional, 0)}</td><td className={`num ${tone(t.realizedGain)}`}>{usd(t.realizedGain, 0)}</td><td className="num">{usd(t.tax, 0)}</td><td className="num">{usd(t.commission)}</td></tr>))}
                    </tbody>
                  </table></div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-4">
                    <Stat label="רווח ממומש נטו" value={<span className={tone(r.realizedGain)}>{usd(r.realizedGain, 0)}</span>} />
                    <Stat label="מס משוער (לאחר קיזוז)" value={usd(r.estTax, 0)} />
                    <Stat label="עלות ביצוע" value={usd(r.totalCost)} />
                    <Stat label="אחרי הפעולה" value={<span className="text-sm">TQQQ {pct(r.after.tqqqWeightInvested, 1)} · {effectiveLeverage(r.after.tqqqWeightInvested).toFixed(2)}x</span>} sub={`QLD ${num(r.after.qldUnits, 0)} · TQQQ ${num(r.after.tqqqUnits, 0)} · מזומן ${usd(r.after.cash, 0)}`} />
                  </div>
                  <div className="flex items-center justify-between mt-4">
                    <p className="text-[11px] text-mute">מס לפי עלות ממוצעת, לפני הצמדה/קיזוזים שנתיים. ביצוע בפתיחת יום המסחר הבא לאחר איתות רשמי. אין זו המלצה.</p>
                    <button className="btn text-xs" onClick={recordTrades}>רשום כבוצע</button>
                  </div>
                </>
              )}
            </>
          )}
        </Section>
        <Section title="עסקאות שנרשמו">
          {!tx.data?.length ? <p className="text-sm text-mute">אין עסקאות.</p> : (
            <div className="overflow-x-auto max-h-64"><table className="data">
              <thead><tr><th>תאריך</th><th>קרן</th><th>פעולה</th><th>יחידות</th><th>מחיר</th><th>עמלה</th><th>מס</th></tr></thead>
              <tbody>{tx.data.map((t) => <tr key={String(t.id)}><td className="num">{t.trade_date}</td><td>{t.symbol}</td><td>{t.side}</td><td className="num">{num(+t.units, 2)}</td><td className="num">{usd(+t.price)}</td><td className="num">{usd(+t.commission)}</td><td className="num">{usd(+t.tax, 0)}</td></tr>)}</tbody>
            </table></div>
          )}
        </Section>
      </div>
    </div>
  );
}
