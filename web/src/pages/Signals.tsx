import { useMemo, useState } from "react";
import { api, loadMarket } from "../lib/api";
import { fmtDateTime, pct, signedPct, STATUS_EN, tone, useAsync, usd } from "../lib/util";
import { Badge, Empty, ErrorBox, Loading, Section, Segmented } from "../components/ui";

export default function Signals() {
  const q = useAsync(async () => { const [signals, m] = await Promise.all([api.signals(1000), loadMarket()]); return { signals, m }; });
  const [kind, setKind] = useState<"all" | "official" | "early_warning">("official");
  const [source, setSource] = useState<"all" | "live" | "backfill">("all");
  const [strategy, setStrategy] = useState("all");

  const rows = useMemo(() => {
    if (!q.data) return [];
    const { data } = q.data.m;
    const idx = new Map(data.dates.map((d, i) => [d, i]));
    const fwd = (sym: "QQQ" | "QLD" | "TQQQ", d: string, n: number) => {
      const i = idx.get(d); if (i == null || i + n >= data.dates.length) return null;
      return data.close[sym][i + n] / data.close[sym][i] - 1;
    };
    return q.data.signals
      .filter((s) => (kind === "all" || s.kind === kind) && (source === "all" || s.source === source) && (strategy === "all" || s.strategy_key === strategy))
      .map((s) => {
        // after-the-fact: TQQQ minus QLD forward return → did the leverage change help?
        const diff = (n: number) => { const t = fwd("TQQQ", s.signal_date, n), l = fwd("QLD", s.signal_date, n); return t == null || l == null ? null : t - l; };
        const helped = (n: number) => { const d = diff(n); if (d == null || s.new_tqqq === s.prev_tqqq) return null; return (s.new_tqqq > s.prev_tqqq ? 1 : -1) * d; };
        return { s, q21: fwd("QQQ", s.signal_date, 21), q63: fwd("QQQ", s.signal_date, 63), h21: helped(21), h63: helped(63) };
      });
  }, [q.data, kind, source, strategy]);

  if (q.loading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const keys = [...new Set(q.data!.signals.map((s) => s.strategy_key))];
  const scored = rows.filter((r) => r.h63 != null);
  const hit = scored.length ? scored.filter((r) => r.h63! > 0).length / scored.length : null;

  return (
    <Section title="היסטוריית איתותים" right={<>
      <select className="input w-auto text-xs" value={strategy} onChange={(e) => setStrategy(e.target.value)}><option value="all">כל האסטרטגיות</option>{keys.map((k) => <option key={k}>{k}</option>)}</select>
      <Segmented value={kind} onChange={setKind} options={[{ value: "official", label: "רשמי" }, { value: "early_warning", label: "מקדים" }, { value: "all", label: "הכל" }]} />
      <Segmented value={source} onChange={setSource} options={[{ value: "all", label: "All" }, { value: "live", label: "Live" }, { value: "backfill", label: "Backfill" }]} />
    </>}>
      {hit != null && <p className="text-xs text-mute mb-3">בדיעבד: בכמה מהאיתותים שינוי המינוף "עזר" לאחר 63 ימי מסחר (תשואת TQQQ מול QLD בכיוון השינוי): <span className="num text-fg">{pct(hit, 0)}</span> מתוך <span className="num">{scored.length}</span>. מדד מחקרי בלבד.</p>}
      {!rows.length ? <Empty>אין איתותים להצגה.</Empty> : (
        <div className="overflow-x-auto"><table className="data">
          <thead><tr><th>תאריך איתות</th><th>נוצר</th><th>אסטרטגיה</th><th>סוג</th><th>סטטוס</th><th>RV</th><th>הקצאה קודמת</th><th>הקצאה חדשה</th><th>ביצוע תאורטי</th><th>QQQ +1M</th><th>QQQ +3M</th><th>אפקט +1M</th><th>אפקט +3M</th><th>התראה</th></tr></thead>
          <tbody>{rows.map(({ s, q21, q63, h21, h63 }) => (
            <tr key={s.id} title={s.reason}>
              <td className="num">{s.signal_date}</td><td className="num text-mute text-xs">{fmtDateTime(s.created_at)}</td>
              <td className="text-xs">{s.strategy_key} v{s.strategy_version}{s.source === "backfill" && <span className="text-mute"> · bf</span>}</td>
              <td>{s.kind === "official" ? <Badge tone="info">רשמי</Badge> : <Badge tone="warn">מקדים</Badge>}</td>
              <td className="text-[11px]" dir="ltr">{STATUS_EN[s.status] ?? s.status}</td>
              <td className="num">{pct(s.rv)}</td>
              <td className="num">{pct(1 - s.prev_tqqq, 0)}/{pct(s.prev_tqqq, 0)}</td>
              <td className={`num ${s.new_tqqq > s.prev_tqqq ? "text-up" : "text-down"}`}>{pct(1 - s.new_tqqq, 0)}/{pct(s.new_tqqq, 0)}</td>
              <td className="num text-xs">{s.exec_date ?? "—"}{s.exec_price_tqqq ? ` · Q ${usd(s.exec_price_qld)} T ${usd(s.exec_price_tqqq)}` : ""}</td>
              <td className={`num ${tone(q21)}`}>{signedPct(q21, 1)}</td><td className={`num ${tone(q63)}`}>{signedPct(q63, 1)}</td>
              <td className={`num ${tone(h21)}`}>{signedPct(h21, 1)}</td><td className={`num ${tone(h63)}`}>{signedPct(h63, 1)}</td>
              <td className="text-xs">{s.notification_status?.logs?.length ? s.notification_status.logs.map((l) => `${l.channel}:${l.status}`).join(" ") : "—"}</td>
            </tr>))}
          </tbody>
        </table></div>
      )}
      <p className="text-[11px] text-mute mt-3">הקצאה מוצגת כ־QLD/TQQQ. איתותים נשמרים כרשומות שאינן ניתנות לשינוי; שינוי פרמטרים יוצר גרסה חדשה ואינו משכתב היסטוריה.</p>
    </Section>
  );
}
