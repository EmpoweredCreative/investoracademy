import type { TradePlan } from "@prisma/client";
import { prisma } from "@/lib/db";

/** A plan as the desk and journal see it. */
export function serializePlan(p: TradePlan & { underlying: { symbol: string } }) {
  return {
    id: p.id,
    symbol: p.underlying.symbol,
    status: p.status,
    strategyType: p.strategyType,
    legs: p.legs,
    quantity: p.quantity,
    limitPrice: p.limitPrice.toNumber(),
    thesis: p.thesis,
    targetPrice: p.targetPrice?.toNumber() ?? null,
    stopPrice: p.stopPrice?.toNumber() ?? null,
    spotAtPlan: p.spotAtPlan?.toNumber() ?? null,
    sectorEtf: p.sectorEtf,
    sectorBias: p.sectorBias,
    createdAt: p.createdAt,
    filledAt: p.filledAt,
    suggestion: p.suggestion,
  };
}
export type SerializedPlan = ReturnType<typeof serializePlan>;

/** Last expiration among a plan's legs (YYYY-MM-DD). */
const lastExpiry = (legs: unknown) =>
  ((legs as { expiration: string }[]) ?? []).map((l) => l.expiration).sort().at(-1) ?? null;

/** Drafts whose contracts have all expired can't be traded any more: mark them EXPIRED. */
export async function expireStalePlans(accountId: string) {
  const today = new Date().toISOString().slice(0, 10);
  const drafts = await prisma.tradePlan.findMany({ where: { accountId, status: "DRAFT" }, select: { id: true, legs: true } });
  const stale = drafts.filter((d) => {
    const last = lastExpiry(d.legs);
    return last != null && last < today;
  });
  if (stale.length) await prisma.tradePlan.updateMany({ where: { id: { in: stale.map((d) => d.id) } }, data: { status: "EXPIRED" } });
}
