/**
 * Turn option legs into trades the way a trader thinks about them.
 *
 * Brokers report legs, not trades: Schwab sends each leg of an order as its own
 * transaction, condors are often legged in as two spreads, and a roll closes one
 * position and opens the next in the same order. A "campaign" is one trade from
 * first open to final close, rolls included, so win rate and P/L are per idea.
 */

import { groupLegs, inferStrategy } from "@/lib/schwab/sync";

export interface CampaignLeg {
  id: string;
  underlyingId: string;
  callPut: "CALL" | "PUT";
  short: boolean;
  strike: number;
  quantity: number;
  expiration: number | null; // ms
  openedAt: number; // ms
  closedAt: number | null; // ms; null while open
  pnl: number | null; // realized, once closed
  strategyType: string | null;
  groupId: string | null;
}

export interface Campaign {
  strategyType: string;
  underlyingId: string;
  legIds: string[];
  openedAt: number;
  closedAt: number | null;
  closed: boolean;
  pnl: number;
  rolls: number;
}

/** A roll's closing and opening legs land in the same order, seconds apart. */
const ROLL_WINDOW_MS = 60_000;
const LEAP_MS = 270 * 86_400_000;
const CREDIT_PUT = "BULL_PUT_SPREAD";
const CREDIT_CALL = "BEAR_CALL_SPREAD";

interface Unit {
  legs: CampaignLeg[];
  strategyType: string;
}

/** What a lone leg is, given what else the account held at the time. */
function singleType(leg: CampaignLeg, ctx: { sharesHeld: boolean; longCallCover: boolean }): string {
  if (leg.strategyType) return leg.strategyType;
  if (leg.short) {
    if (leg.callPut === "PUT") return "SHORT_PUT";
    if (ctx.longCallCover) return "TIME_SPREAD"; // short call against a longer-dated long call (diagonal / PMCC)
    return ctx.sharesHeld ? "COVERED_CALL" : "SHORT_CALL";
  }
  const longDated = leg.expiration != null && leg.expiration - leg.openedAt > LEAP_MS;
  if (leg.callPut === "CALL") return longDated ? "LEAP_CALL" : "LONG_CALL";
  return longDated ? "LEAP_PUT" : "LONG_PUT";
}

const overlaps = (a: CampaignLeg, b: CampaignLeg) =>
  a.openedAt <= (b.closedAt ?? Infinity) && b.openedAt <= (a.closedAt ?? Infinity);

/**
 * @param sharesHeldFor underlyings where the account has held shares (short calls there are covered)
 */
export function buildCampaigns(legs: CampaignLeg[], sharesHeldFor: Set<string>): Campaign[] {
  // 1. Units: legs opened together (stored group, or same-order cluster), else a single leg.
  const units: Unit[] = [];
  const used = new Set<string>();
  const byGroup = new Map<string, CampaignLeg[]>();
  for (const l of legs) if (l.groupId) byGroup.set(l.groupId, [...(byGroup.get(l.groupId) ?? []), l]);
  for (const g of byGroup.values()) {
    g.forEach((l) => used.add(l.id));
    units.push({ legs: g, strategyType: g[0].strategyType ?? inferType(g) });
  }
  const loose = legs.filter((l) => !used.has(l.id));
  for (const g of groupLegs(loose.map((l) => ({ ...l, expiration: l.expiration != null ? new Date(l.expiration) : null })))) {
    const g2 = loose.filter((l) => g.ids.includes(l.id));
    g2.forEach((l) => used.add(l.id));
    units.push({ legs: g2, strategyType: g.strategyType });
  }
  const longCalls = legs.filter((l) => !l.short && l.callPut === "CALL");
  for (const l of legs) {
    if (used.has(l.id)) continue;
    const longCallCover =
      l.short &&
      l.callPut === "CALL" &&
      longCalls.some((c) => c.id !== l.id && c.underlyingId === l.underlyingId && (c.expiration ?? 0) > (l.expiration ?? 0) && overlaps(c, l));
    // A long call that backs short calls is part of the diagonal, not a separate bet.
    const backsShorts =
      !l.short &&
      l.callPut === "CALL" &&
      legs.some((s) => s.short && s.callPut === "CALL" && s.underlyingId === l.underlyingId && (l.expiration ?? 0) > (s.expiration ?? 0) && overlaps(s, l));
    units.push({
      legs: [l],
      strategyType: backsShorts ? "TIME_SPREAD" : singleType(l, { sharesHeld: sharesHeldFor.has(l.underlyingId), longCallCover }),
    });
  }

  // 2. Campaigns start as units; a put credit spread and a call credit spread on the same
  //    underlying and expiration, open at the same time, are one iron condor legged in.
  const campaigns = units.map((u) => ({ ...u, rolls: 0 }));
  for (const a of campaigns) {
    if (a.strategyType !== CREDIT_PUT) continue;
    const b = campaigns.find(
      (c) =>
        c !== a &&
        c.legs.length > 0 &&
        c.strategyType === CREDIT_CALL &&
        c.legs[0].underlyingId === a.legs[0].underlyingId &&
        c.legs[0].expiration === a.legs[0].expiration &&
        c.legs[0].quantity === a.legs[0].quantity &&
        overlaps(c.legs[0], a.legs[0])
    );
    if (!b) continue;
    a.legs.push(...b.legs);
    a.strategyType = "IRON_CONDOR";
    b.legs = [];
  }
  let live = campaigns.filter((c) => c.legs.length);

  // 3. Rolls: a campaign opened the moment legs of an earlier one (same underlying, same
  //    option types) closed continues that campaign.
  live.sort((x, y) => start(x) - start(y));
  for (const next of [...live]) {
    if (!next.legs.length) continue;
    const t = start(next);
    const types = new Set(next.legs.map((l) => `${l.callPut}${l.short}`));
    const prev = live.find(
      (p) =>
        p !== next &&
        p.legs.length &&
        p.legs[0].underlyingId === next.legs[0].underlyingId &&
        start(p) < t &&
        p.legs.some((l) => l.closedAt != null && Math.abs(l.closedAt - t) <= ROLL_WINDOW_MS && types.has(`${l.callPut}${l.short}`))
    );
    if (!prev) continue;
    prev.legs.push(...next.legs);
    prev.rolls += 1 + next.rolls;
    next.legs = [];
  }
  live = live.filter((c) => c.legs.length);

  return live.map((c) => {
    const closed = c.legs.every((l) => l.closedAt != null);
    return {
      strategyType: c.strategyType,
      underlyingId: c.legs[0].underlyingId,
      legIds: c.legs.map((l) => l.id),
      openedAt: start(c),
      closedAt: closed ? Math.max(...c.legs.map((l) => l.closedAt!)) : null,
      closed,
      pnl: c.legs.reduce((s, l) => s + (l.pnl ?? 0), 0),
      rolls: c.rolls,
    };
  });
}

function start(c: { legs: CampaignLeg[] }) {
  return Math.min(...c.legs.map((l) => l.openedAt));
}

function inferType(g: CampaignLeg[]): string {
  return inferStrategy(g, g[0].expiration != null ? new Date(g[0].expiration) : null, 0) ?? "CUSTOM";
}
