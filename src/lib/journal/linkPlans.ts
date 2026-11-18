import { Prisma } from "@prisma/client";
import { applyPlanToLegs } from "./applyPlan";
import { matchPlan, type FillLeg } from "./planMatch";
import { STRATEGY_TYPE_LABELS } from "./labels";

type Tx = Prisma.TransactionClient;

/** What's stored on TradePlan.suggestion: a close-but-not-exact fill, and fills you've said aren't it. */
export interface StoredSuggestion {
  instanceIds?: string[];
  legs?: { side: string; quantity: number; strike: number; callPut: string; expiration: string }[];
  differences?: string[];
  openedAt?: string;
  dismissedIds?: string[];
}

const DAY = 864e5;

/**
 * After a Schwab sync imports fills: join each open plan to its fill. An exact
 * match links on its own (applyPlanToLegs) and tells you; a close match is saved
 * on the plan as a suggestion to confirm, once. Runs before the sync groups
 * loose legs, so a linked fill keeps the plan's key.
 */
export async function linkTradePlans(tx: Tx, accountId: string, userId: string) {
  const plans = await tx.tradePlan.findMany({
    where: { accountId, status: "DRAFT" },
    include: { underlying: { select: { symbol: true } } },
    orderBy: { createdAt: "asc" },
  });
  if (!plans.length) return;
  const planIds = new Set((await tx.tradePlan.findMany({ where: { accountId }, select: { id: true } })).map((p) => p.id));

  for (const plan of plans) {
    // A fill is imported after it happens, which is after the plan; allow a day for plans written right after placing.
    const instances = await tx.strategyInstance.findMany({
      where: {
        accountId,
        underlyingId: plan.underlyingId,
        instrumentType: "OPTION",
        journalTrade: { isNot: null },
        createdAt: { gte: new Date(plan.createdAt.getTime() - 2 * DAY) },
      },
      include: { journalTrade: { select: { entryDateTime: true } } },
    });
    const stored = (plan.suggestion ?? {}) as StoredSuggestion;
    const dismissed = new Set(stored.dismissedIds ?? []);
    const fills: FillLeg[] = instances
      .filter((i) => !(i.strategyGroupId && planIds.has(i.strategyGroupId)) && !dismissed.has(i.id))
      .filter((i) => i.callPut && i.strike && i.expiration && i.longShort)
      .map((i) => ({
        id: i.id,
        groupKey: i.strategyGroupId ?? i.id,
        side: i.longShort === "SHORT" ? "SELL" : "BUY",
        quantity: i.quantity.toNumber(),
        callPut: i.callPut!,
        strike: i.strike!.toNumber(),
        expiration: i.expiration!.toISOString().slice(0, 10),
        openedAt: (i.journalTrade?.entryDateTime ?? i.createdAt).getTime(),
      }));

    const legs = plan.legs as unknown as { side: "BUY" | "SELL"; ratio: number; callPut: "CALL" | "PUT"; strike: number; expiration: string }[];
    const match = matchPlan({ legs, quantity: plan.quantity, createdAt: plan.createdAt.getTime() }, fills);
    if (!match) continue;
    const label = `${plan.underlying.symbol} ${plan.strategyType ? (STRATEGY_TYPE_LABELS[plan.strategyType] ?? plan.strategyType) : "trade"}`;

    if (match.kind === "exact") {
      await applyPlanToLegs(tx, plan, match.instanceIds);
      await tx.notification.create({
        data: { userId, accountId, title: `${label} filled`, body: `Your ${label} plan filled at Schwab and joined its journal page, with your chart, ticket and notes.` },
      });
      planIds.add(plan.id);
      continue;
    }

    const already = (stored.instanceIds ?? []).slice().sort().join(",") === match.instanceIds.slice().sort().join(",");
    if (already) continue;
    const byId = new Map(fills.map((f) => [f.id, f]));
    const suggestion: StoredSuggestion = {
      instanceIds: match.instanceIds,
      legs: match.instanceIds.map((id) => byId.get(id)!).map((f) => ({ side: f.side, quantity: f.quantity, strike: f.strike, callPut: f.callPut, expiration: f.expiration })),
      differences: match.differences,
      openedAt: new Date(match.openedAt).toISOString(),
      dismissedIds: stored.dismissedIds,
    };
    await tx.tradePlan.update({ where: { id: plan.id }, data: { suggestion: suggestion as Prisma.InputJsonValue } });
    await tx.notification.create({
      data: { userId, accountId, title: `Did your ${label} fill?`, body: `A Schwab fill looks like your ${label} plan but differs: ${match.differences.join("; ")}. Open the plan to link it.` },
    });
  }
}
