/** Pure numbers behind the Core page: cost per share, goals, and how premium is drawn. */

export const ROUND_LOT = 100;

export interface CostInput {
  /** Cost of every lot bought since the stock started counting (tax basis, incl. shares since sold). */
  boughtCost: number;
  /** Proceeds of the shares sold from those lots (called away, sold). */
  soldProceeds: number;
  /** Net wheel income: premium (losses included) plus dividends. */
  wheelIncome: number;
  shares: number;
  /** Schwab's basis for the shares held now. */
  taxBasis: number;
}

export interface CostResult {
  /** Your own money still in the stock: bought − sold − wheel income. */
  cashIn: number;
  /** Your cost per share after every dollar of wheel income; null with no shares. */
  yourCostPerShare: number | null;
  taxBasisPerShare: number | null;
  /** With no shares left: what the position made in total. */
  result: number | null;
}

export function costPerShare(c: CostInput): CostResult {
  const cashIn = c.boughtCost - c.soldProceeds - c.wheelIncome;
  if (c.shares <= 0) return { cashIn, yourCostPerShare: null, taxBasisPerShare: null, result: -cashIn };
  return { cashIn, yourCostPerShare: cashIn / c.shares, taxBasisPerShare: c.taxBasis / c.shares, result: null };
}

/** A goal set as a % of the account, in shares at today's price, rounded up to a 100-share lot. */
export function sharesForPct(pct: number, netLiq: number, price: number): number {
  if (pct <= 0 || netLiq <= 0 || price <= 0) return 0;
  return Math.ceil((netLiq * pct) / 100 / price / ROUND_LOT) * ROUND_LOT;
}

/** Progress toward a goal in 100-share lots: full lots held and lots in the goal. */
export function lotProgress(shares: number, goal: number | null) {
  const lotsHeld = Math.floor(shares / ROUND_LOT);
  const lotsGoal = goal ? Math.ceil(goal / ROUND_LOT) : null;
  return { lotsHeld, lotsGoal, toNextLot: ROUND_LOT - (shares % ROUND_LOT) };
}

/**
 * Replay a stock's money in date order (income signed, spending negative) and
 * return, per income event, the cash top-up a loss needs so the available
 * premium never goes below $0. Same rule as settling one trade at a time.
 */
export function lossTopUps(events: { key: string; at: number; amount: number; income: boolean }[]): Map<string, number> {
  const out = new Map<string, number>();
  let balance = 0;
  for (const e of [...events].sort((a, b) => a.at - b.at || Number(b.income) - Number(a.income))) {
    balance += e.amount;
    if (e.income && e.amount < 0 && balance < 0) {
      out.set(e.key, -balance);
      balance = 0;
    }
  }
  return out;
}

/** When a stock's oldest unspent premium came in: income is spent oldest first. */
export function oldestUnspent(income: { at: number; amount: number }[], spent: number): number | null {
  let toCover = spent;
  for (const i of [...income].filter((i) => i.amount > 0).sort((a, b) => a.at - b.at)) {
    if (toCover < i.amount - 0.004) return i.at;
    toCover -= i.amount;
  }
  return null;
}

export interface Source {
  underlyingId: string;
  available: number;
  /** When its oldest unspent premium came in; older pays first. */
  oldest: number;
}

/**
 * Split a purchase across stocks' available premium: the oldest premium first,
 * unless the person chose a split. Never takes more than a stock has.
 */
export function drawOldestFirst(sources: Source[], amount: number, chosen?: Record<string, number>): { underlyingId: string; amount: number }[] {
  const cents = (n: number) => Math.round(n * 100) / 100;
  if (chosen) {
    return sources
      .map((s) => ({ underlyingId: s.underlyingId, amount: cents(Math.min(Math.max(chosen[s.underlyingId] ?? 0, 0), s.available)) }))
      .filter((d) => d.amount > 0);
  }
  let left = amount;
  const out: { underlyingId: string; amount: number }[] = [];
  for (const s of [...sources].filter((s) => s.available > 0).sort((a, b) => a.oldest - b.oldest)) {
    if (left <= 0.004) break;
    const take = cents(Math.min(s.available, left));
    if (take > 0) out.push({ underlyingId: s.underlyingId, amount: take });
    left = cents(left - take);
  }
  return out;
}
