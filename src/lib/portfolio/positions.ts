import type { CallPut, LongShort, Prisma, StrategyType } from "@prisma/client";
import { inferStrategy } from "@/lib/schwab/sync";

type Leg = {
  id: string;
  underlyingId: string;
  strategyGroupId: string | null;
  strategyType: StrategyType | null;
  callPut: CallPut | null;
  longShort: LongShort | null;
  strike: Prisma.Decimal | null;
  expiration: Date | null;
  quantity: Prisma.Decimal;
};

/**
 * Open option legs grouped as positions. Schwab only groups legs placed in one
 * order, so a condor legged in over two days, or a call spread whose short leg
 * was sold later, arrives as separate trades. Here every leg on one underlying
 * and expiry that together form a recognised strategy (same contract count) is
 * one trade, and a group's label is refreshed from the legs still open (a condor
 * whose call side was closed is a put spread). Covered calls stay on their own:
 * they belong with the shares. Returns copies; the stored legs aren't touched.
 */
export function regroupPositions<T extends Leg>(legs: T[]): T[] {
  const buckets = new Map<string, T[]>();
  for (const l of legs) {
    if (l.strategyType === "COVERED_CALL" || !l.callPut || l.strike == null) continue;
    const key = `${l.underlyingId}|${l.expiration?.toISOString().slice(0, 10) ?? ""}`;
    buckets.set(key, [...(buckets.get(key) ?? []), l]);
  }
  const infer = (ls: T[]) =>
    inferStrategy(
      ls.map((l) => ({ callPut: l.callPut!, strike: l.strike!.toNumber(), short: l.longShort === "SHORT" })),
      ls[0].expiration,
      0
    );

  const patch = new Map<string, { strategyGroupId: string; strategyType: StrategyType }>();
  for (const [key, ls] of buckets) {
    const sameSize = ls.every((l) => l.quantity.eq(ls[0].quantity));
    const merged = sameSize && ls.length > 1 ? infer(ls) : null;
    // A short put and a short call opened separately are usually two ideas, not a strangle.
    if (merged && merged !== "SHORT_STRANGLE") {
      for (const l of ls) patch.set(l.id, { strategyGroupId: `pos:${key}`, strategyType: merged });
      continue;
    }
    // Otherwise keep each existing group, relabelled from its open legs.
    const groups = new Map<string, T[]>();
    for (const l of ls) if (l.strategyGroupId) groups.set(l.strategyGroupId, [...(groups.get(l.strategyGroupId) ?? []), l]);
    for (const [gid, g] of groups) {
      const type = g.length > 1 ? infer(g) : null;
      if (type && type !== g[0].strategyType) for (const l of g) patch.set(l.id, { strategyGroupId: gid, strategyType: type });
    }
  }
  return legs.map((l) => (patch.has(l.id) ? { ...l, ...patch.get(l.id)! } : l));
}
