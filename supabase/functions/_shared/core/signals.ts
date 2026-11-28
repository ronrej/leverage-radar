// Daily evaluation → status + natural-language explanation, alert-event detection, dedupe keys.
import { exceedsBand, round9, targetTqqqWeight, type StrategyParams } from "./strategy.ts";

export type Status = "HOLD" | "INCREASE_LEVERAGE" | "REDUCE_LEVERAGE" | "MONTHLY_REBALANCE";
export type SignalKind = "official" | "early_warning" | "none";

export interface Evaluation {
  status: Status;
  kind: SignalKind;
  target: number;      // target TQQQ weight
  actual: number;      // current TQQQ weight (model or user portfolio)
  deviation: number;   // actual - target
  direction: "increase" | "reduce" | null;
  isRebalanceDay: boolean;
  rv: number;
  explanation: string; // Hebrew
}

/** Mid-month early warnings use at least this deviation, so zero-band strategies do not warn on daily drift. Official checks use the exact band. */
export const EARLY_WARNING_MIN_DEVIATION = 0.05;

const pct = (x: number, d = 0) => `${(x * 100).toFixed(d)}%`;

export function evaluate(args: { rv: number; actual: number; params: StrategyParams; isRebalanceDay: boolean }): Evaluation {
  const { rv, actual, params, isRebalanceDay } = args;
  const target = targetTqqqWeight(rv, params);
  const deviation = round9(actual - target);
  const breach = isRebalanceDay ? exceedsBand(actual, target, params.band) : exceedsBand(actual, target, Math.max(params.band, EARLY_WARNING_MIN_DEVIATION));
  const direction = !breach ? null : target > actual ? "increase" : "reduce";
  const bandTxt = params.band > 0 ? `רצועת אי־מסחר ${pct(params.band)}` : "ללא רצועת אי־מסחר";
  const rvTxt = `RV${params.window} = ${pct(rv, 1)}`;
  let status: Status = "HOLD";
  let kind: SignalKind = "none";
  let explanation: string;

  if (isRebalanceDay && breach) {
    status = "MONTHLY_REBALANCE"; kind = "official";
    explanation = `מועד איזון רשמי. ${rvTxt} → יעד TQQQ ${pct(target)}; בפועל ${pct(actual)}. הסטייה (${pct(Math.abs(deviation))}) חורגת מ${bandTxt}. ` +
      (direction === "increase" ? "יש להגדיל חשיפה ל־TQQQ" : "יש להקטין חשיפה ל־TQQQ") + " בפתיחת יום המסחר הבא.";
  } else if (isRebalanceDay) {
    explanation = `מועד בדיקת איזון רשמי — אין צורך בפעולה. ${rvTxt}, יעד TQQQ ${pct(target)}, בפועל ${pct(actual)}; הסטייה בתוך ${bandTxt}.`;
  } else if (breach) {
    status = direction === "increase" ? "INCREASE_LEVERAGE" : "REDUCE_LEVERAGE"; kind = "early_warning";
    explanation = `איתות מקדים בלבד (Early Warning) — לא לביצוע. ${rvTxt} → יעד TQQQ ${pct(target)} לעומת ${pct(actual)} בפועל. ` +
      (direction === "reduce" ? "התנודתיות עלתה; אם המצב יימשך, באיזון הקרוב יידרש להקטין מינוף." : "התנודתיות ירדה; אם המצב יימשך, באיזון הקרוב יידרש להגדיל מינוף.");
  } else {
    explanation = `אין צורך בפעולה. ${rvTxt}, יעד TQQQ ${pct(target)}, בפועל ${pct(actual)} — בתוך ${bandTxt}.`;
  }
  return { status, kind, target, actual, deviation, direction, isRebalanceDay, rv, explanation };
}

// ---------- alert events ----------
export type EventType =
  | "rv15_cross_25" | "rv15_cross_30" | "target_shift" | "vol_spike"
  | "rebalance_day" | "portfolio_out_of_band" | "data_stale";

export interface AlertEvent { type: EventType; key: string; date: string; severity: "info" | "warning" | "critical"; title: string; body: string; early: boolean }

/** Deterministic unique id per event → used as unique key in notification_logs. */
export const eventKey = (type: EventType, date: string, scope = "global") => `${type}:${scope}:${date}`;

export interface DayMetrics { date: string; rv5: number | null; rv15: number | null; rv20: number | null; rv60: number | null; ret: number | null }

export const TARGET_SHIFT_THRESHOLD = 0.2; // 20pp day-over-day change in target is "significant"

export function detectMarketEvents(today: DayMetrics, prev: DayMetrics | null, targets?: { strategyKey: string; today: number; prev: number | null }[]): AlertEvent[] {
  const ev: AlertEvent[] = [];
  const d = today.date;
  const cross = (lvl: number) => prev?.rv15 != null && today.rv15 != null && (prev.rv15 < lvl) !== (today.rv15 < lvl);
  for (const [lvl, type] of [[0.25, "rv15_cross_25"], [0.30, "rv15_cross_30"]] as const) {
    if (cross(lvl)) {
      const up = today.rv15! >= lvl;
      ev.push({ type, key: eventKey(type, d), date: d, severity: lvl === 0.3 ? "critical" : "warning", early: true,
        title: `RV15 ${up ? "עלה מעל" : "ירד מתחת ל"}־${lvl * 100}%`,
        body: `RV15: ${pct(prev!.rv15!, 1)} → ${pct(today.rv15!, 1)}. Early Warning — האיתות הרשמי נבדק רק במועד האיזון.` });
    }
  }
  // Volatility spike: short-term RV ≥ 2× long-term, or a daily move > 4σ of RV60.
  if (today.rv5 != null && today.rv60 != null && today.rv60 > 0) {
    const sigma = today.rv60 / Math.sqrt(252);
    const big = today.ret != null && Math.abs(today.ret) > 4 * sigma;
    if (today.rv5 >= 2 * today.rv60 || big) {
      ev.push({ type: "vol_spike", key: eventKey("vol_spike", d), date: d, severity: "critical", early: true,
        title: "התפרצות חריגה של תנודתיות",
        body: `RV5 ${pct(today.rv5, 1)} מול RV60 ${pct(today.rv60, 1)}${today.ret != null ? `, תשואה יומית ${pct(today.ret, 2)}` : ""}.` });
    }
  }
  for (const t of targets ?? []) {
    if (t.prev != null && Math.abs(t.today - t.prev) >= TARGET_SHIFT_THRESHOLD - 1e-9) {
      ev.push({ type: "target_shift", key: eventKey("target_shift", d, t.strategyKey), date: d, severity: "warning", early: true,
        title: `שינוי משמעותי ביעד TQQQ (${t.strategyKey})`, body: `יעד TQQQ: ${pct(t.prev)} → ${pct(t.today)}. Early Warning בלבד.` });
    }
  }
  return ev;
}

/** Alert text in the canonical LEVERAGE RADAR format. */
export function formatRebalanceAlert(a: { rvLabel: string; rv: number; targetTqqq: number; currentTqqq: number; date: string; reason: string }): string {
  const diff = a.targetTqqq - a.currentTqqq;
  const verb = diff < 0 ? "Reduce" : "Increase";
  return [
    "LEVERAGE RADAR", "", "Monthly Rebalance Signal", "",
    `${a.rvLabel}: ${pct(a.rv, 1)}`, "",
    "Target Allocation:", `QLD: ${pct(1 - a.targetTqqq)}`, `TQQQ: ${pct(a.targetTqqq)}`, "",
    `Current TQQQ Allocation: ${pct(a.currentTqqq)}`, "",
    `Action: ${verb} TQQQ exposure by approximately ${Math.round(Math.abs(diff) * 100)} percentage points, before taxes and costs.`, "",
    `Reason: ${a.reason}`, "", `Signal Date: ${a.date}`, "", "Execution: Next Trading Session",
  ].join("\n");
}

export function reasonFor(rv: number, direction: "increase" | "reduce" | null): string {
  if (direction === "reduce") return rv >= 0.3 ? "High realized volatility." : "Elevated realized volatility.";
  if (direction === "increase") return "Realized volatility declined.";
  return "Within no-trade band.";
}
