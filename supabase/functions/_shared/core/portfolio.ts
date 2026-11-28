// Personal portfolio rebalance calculator (QLD / TQQQ + cash). Average-cost basis.
import { exceedsBand, round9 } from "./strategy.ts";

export interface PortfolioInput {
  qldUnits: number; tqqqUnits: number; cash: number;
  qldPrice: number; tqqqPrice: number;
  qldCostBasis: number;  // total original cost of QLD holding
  tqqqCostBasis: number; // total original cost of TQQQ holding
  taxRate: number;       // e.g. 0.25
  commissionPerTrade: number; // fixed $ per order
  commissionBps: number;      // variable, basis points of notional
  targetTqqq: number; band: number;
  deployCash: boolean;        // invest cash into the target mix
  wholeUnits: boolean;
  force?: boolean;            // compute trades even inside band
}

export interface TradeLine { symbol: "QLD" | "TQQQ"; side: "BUY" | "SELL" | "NONE"; units: number; notional: number; realizedGain: number; tax: number; commission: number }

export interface PortfolioResult {
  value: number; invested: number;
  weights: { qld: number; tqqq: number; cash: number };
  tqqqWeightInvested: number;
  deviation: number; needsAction: boolean;
  trades: TradeLine[];
  realizedGain: number; estTax: number; totalCost: number;
  after: { qldUnits: number; tqqqUnits: number; cash: number; tqqqWeightInvested: number; effectiveLeverage: number };
  message: string;
}

export function computeRebalance(p: PortfolioInput): PortfolioResult {
  const qv = p.qldUnits * p.qldPrice, tv = p.tqqqUnits * p.tqqqPrice;
  const invested = qv + tv, value = invested + p.cash;
  const wT = invested > 0 ? tv / invested : 0;
  const weights = { qld: value ? qv / value : 0, tqqq: value ? tv / value : 0, cash: value ? p.cash / value : 0 };
  const deviation = round9(wT - p.targetTqqq);
  const breach = invested > 0 ? exceedsBand(wT, p.targetTqqq, p.band) : p.cash > 0 && p.deployCash;
  const needsAction = breach || !!p.force;
  const empty = (s: "QLD" | "TQQQ"): TradeLine => ({ symbol: s, side: "NONE", units: 0, notional: 0, realizedGain: 0, tax: 0, commission: 0 });
  const lev = (w: number) => round9(2 + w);

  if (!needsAction) {
    return { value, invested, weights, tqqqWeightInvested: wT, deviation, needsAction: false, trades: [empty("QLD"), empty("TQQQ")],
      realizedGain: 0, estTax: 0, totalCost: 0,
      after: { qldUnits: p.qldUnits, tqqqUnits: p.tqqqUnits, cash: p.cash, tqqqWeightInvested: wT, effectiveLeverage: lev(wT) },
      message: "אין צורך בפעולה — ההקצאה בתוך רצועת אי־המסחר." };
  }

  // Iterate: commissions reduce deployable capital.
  let pool = invested + (p.deployCash ? p.cash : 0);
  let qU = p.qldUnits, tU = p.tqqqUnits, commission = 0;
  for (let k = 0; k < 4; k++) {
    const targetT = (pool - commission) * p.targetTqqq, targetQ = (pool - commission) * (1 - p.targetTqqq);
    tU = targetT / p.tqqqPrice; qU = targetQ / p.qldPrice;
    if (p.wholeUnits) { tU = Math.floor(tU); qU = Math.floor(qU); }
    const dT = Math.abs(tU - p.tqqqUnits) * p.tqqqPrice, dQ = Math.abs(qU - p.qldUnits) * p.qldPrice;
    commission = (dT > 0 ? p.commissionPerTrade : 0) + (dQ > 0 ? p.commissionPerTrade : 0) + (dT + dQ) * p.commissionBps / 1e4;
  }
  const line = (s: "QLD" | "TQQQ", before: number, after: number, price: number, basis: number): TradeLine => {
    const du = after - before;
    if (Math.abs(du) < 1e-9) return empty(s);
    const notional = Math.abs(du) * price;
    const comm = p.commissionPerTrade + notional * p.commissionBps / 1e4;
    if (du > 0) return { symbol: s, side: "BUY", units: du, notional, realizedGain: 0, tax: 0, commission: comm };
    const avg = before > 0 ? basis / before : 0;
    const gain = (price - avg) * -du;
    return { symbol: s, side: "SELL", units: -du, notional, realizedGain: gain, tax: Math.max(0, gain) * p.taxRate, commission: comm };
  };
  const trades = [line("QLD", p.qldUnits, qU, p.qldPrice, p.qldCostBasis), line("TQQQ", p.tqqqUnits, tU, p.tqqqPrice, p.tqqqCostBasis)];
  const realizedGain = trades.reduce((s, t) => s + t.realizedGain, 0);
  // Tax is shown per position; losses offset gains within the same rebalance.
  const estTax = Math.max(0, realizedGain) * p.taxRate;
  const totalCost = trades.reduce((s, t) => s + t.commission, 0);
  const newInvested = qU * p.qldPrice + tU * p.tqqqPrice;
  const cashAfter = value - newInvested - totalCost;
  const wAfter = newInvested > 0 ? (tU * p.tqqqPrice) / newInvested : 0;
  return { value, invested, weights, tqqqWeightInvested: wT, deviation, needsAction: true, trades, realizedGain, estTax, totalCost,
    after: { qldUnits: qU, tqqqUnits: tU, cash: cashAfter, tqqqWeightInvested: wAfter, effectiveLeverage: lev(wAfter) },
    message: breach ? "נדרש איזון — הסטייה חורגת מרצועת אי־המסחר." : "חישוב לפי בקשה (בתוך הרצועה — אין חובה לבצע)." };
}
