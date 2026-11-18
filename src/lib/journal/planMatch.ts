import { inferStrategy } from "./strategy";

export interface PlannedLeg {
  side: "BUY" | "SELL";
  ratio: number;
  callPut: "CALL" | "PUT";
  strike: number;
  expiration: string; // YYYY-MM-DD
}

/** An imported Schwab option fill (one StrategyInstance). */
export interface FillLeg {
  id: string;
  groupKey: string; // legs from one order (strategyGroupId) or the leg itself
  side: "BUY" | "SELL";
  quantity: number;
  callPut: "CALL" | "PUT";
  strike: number;
  expiration: string;
  openedAt: number; // ms
}

export type PlanMatch =
  | { kind: "exact"; instanceIds: string[] }
  | { kind: "near"; instanceIds: string[]; differences: string[]; openedAt: number }
  | null;

const DAY = 864e5;
const NEAR_EXPIRY_DAYS = 7;
const NEAR_STRIKE_PCT = 0.05; // a strike moved up to 5% still counts as "the same trade, adjusted"

const contract = (l: { callPut: string; strike: number; expiration: string }) => `${l.strike}${l.callPut === "CALL" ? "C" : "P"} ${l.expiration}`;
const days = (a: string, b: string) => Math.abs(new Date(`${a}T00:00:00Z`).getTime() - new Date(`${b}T00:00:00Z`).getTime()) / DAY;

/**
 * Does a plan's trade appear among the imported fills?
 * - exact: every planned leg filled at its contract (side, call/put, strike,
 *   expiration) for its full size, possibly across several fills (legging in
 *   or partial fills), all opened after the plan was made.
 * - near: one order's legs with the same shape (strategy, calls/puts, sides),
 *   expirations within a week and strikes within 5% of the plan: "I adjusted
 *   at the last second". Returned with what differs, for you to confirm.
 */
export function matchPlan(plan: { legs: PlannedLeg[]; quantity: number; createdAt: number }, fills: FillLeg[]): PlanMatch {
  const fresh = fills.filter((f) => f.openedAt >= plan.createdAt - DAY);
  if (!fresh.length || !plan.legs.length) return null;

  // Exact: fill each planned leg from same-contract fills, oldest first, to its full size.
  const used = new Set<string>();
  const exact: string[] = [];
  let complete = true;
  for (const leg of plan.legs) {
    const need = leg.ratio * plan.quantity;
    let got = 0;
    for (const f of fresh
      .filter((f) => !used.has(f.id) && f.side === leg.side && f.callPut === leg.callPut && f.strike === leg.strike && f.expiration === leg.expiration)
      .sort((a, b) => a.openedAt - b.openedAt)) {
      if (got + f.quantity > need) continue;
      used.add(f.id);
      exact.push(f.id);
      got += f.quantity;
      if (got === need) break;
    }
    if (got !== need) complete = false;
  }
  if (complete) return { kind: "exact", instanceIds: exact };

  // Near: one order whose legs line up with the plan's, leg for leg.
  const shape = (ls: { callPut: string; side: string; strike: number }[]) =>
    inferStrategy(
      ls.map((l) => ({ callPut: l.callPut as "CALL" | "PUT", strike: l.strike, short: l.side === "SELL" })),
      null,
      0
    );
  const planShape = shape(plan.legs);
  const order = (ls: { callPut: string; side: string; strike: number }[]) =>
    [...ls].sort((a, b) => a.callPut.localeCompare(b.callPut) || a.strike - b.strike || a.side.localeCompare(b.side));
  const planned = order(plan.legs) as PlannedLeg[];

  const groups = new Map<string, FillLeg[]>();
  for (const f of fresh) groups.set(f.groupKey, [...(groups.get(f.groupKey) ?? []), f]);

  let best: { score: number; match: Extract<PlanMatch, { kind: "near" }> } | null = null;
  for (const legs of groups.values()) {
    if (legs.length !== plan.legs.length || shape(legs) !== planShape) continue;
    const got = order(legs) as FillLeg[];
    let score = 0;
    const differences: string[] = [];
    let fits = true;
    got.forEach((f, i) => {
      const p = planned[i];
      if (f.callPut !== p.callPut || f.side !== p.side) fits = false;
      if (Math.abs(f.strike - p.strike) > p.strike * NEAR_STRIKE_PCT || days(f.expiration, p.expiration) > NEAR_EXPIRY_DAYS) fits = false;
      if (f.strike !== p.strike || f.expiration !== p.expiration) differences.push(`${contract(p)} → ${contract(f)}`);
      score += Math.abs(f.strike - p.strike) / p.strike + days(f.expiration, p.expiration) / 30;
    });
    const qty = Math.min(...got.map((f, i) => f.quantity / planned[i].ratio));
    if (qty !== plan.quantity) differences.push(`${plan.quantity} planned → ${qty} filled`);
    if (!fits) continue;
    if (!best || score < best.score) {
      best = { score, match: { kind: "near", instanceIds: legs.map((l) => l.id), differences, openedAt: Math.min(...legs.map((l) => l.openedAt)) } };
    }
  }
  return best?.match ?? null;
}
