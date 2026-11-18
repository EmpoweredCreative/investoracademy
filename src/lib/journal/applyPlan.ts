import { Prisma, type TradePlan } from "@prisma/client";
import { tradeKeyOf } from "./tradeKey";

type Tx = Prisma.TransactionClient;

interface PlanLeg {
  callPut: "CALL" | "PUT";
  side: "BUY" | "SELL";
  strike: number;
  delta?: number | null;
}

const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const priceText = (net: number) => `${fmt(Math.abs(net))} ${net >= 0 ? "credit" : "debit"}`;

/**
 * Join a plan to the Schwab fills that carried it out. The fills' legs take the
 * plan's id as their group (the sync only groups ungrouped legs, so it sticks),
 * which makes the plan's journal page, screenshots and notes the trade's own.
 * Their journal entries get the plan's thesis, target, stop and routine snapshot
 * in place of "Imported from Schwab", any screenshots or notes already on the
 * fill move over, and a note records how the fill compared with the plan.
 */
export async function applyPlanToLegs(tx: Tx, plan: TradePlan, instanceIds: string[]) {
  const picked = await tx.strategyInstance.findMany({
    where: { id: { in: instanceIds }, accountId: plan.accountId, instrumentType: "OPTION" },
    select: { id: true, strategyGroupId: true, underlyingId: true },
  });
  if (picked.length !== instanceIds.length || picked.some((i) => i.underlyingId !== plan.underlyingId)) {
    throw new Error("NOT_FOUND");
  }
  // Take whole trades: a spread's other legs come along with the one picked.
  const groupIds = [...new Set(picked.map((i) => i.strategyGroupId).filter((g): g is string => g != null))];
  const otherPlans = groupIds.length
    ? await tx.tradePlan.count({ where: { id: { in: groupIds.filter((g) => g !== plan.id) }, accountId: plan.accountId } })
    : 0;
  if (otherPlans) throw new Error("That fill is already linked to another plan.");
  const instances = await tx.strategyInstance.findMany({
    where: { accountId: plan.accountId, OR: [{ id: { in: instanceIds } }, ...(groupIds.length ? [{ strategyGroupId: { in: groupIds } }] : [])] },
    include: {
      journalTrade: true,
      underlying: { select: { symbol: true } },
      ledgerEntries: { where: { type: { in: ["PREMIUM_CREDIT", "PREMIUM_DEBIT"] } }, select: { type: true, amount: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const oldKeys = [...new Set(instances.flatMap((i) => (i.journalTrade ? [tradeKeyOf({ id: i.journalTrade.id, strategyInstance: i })] : [])))];
  await tx.strategyInstance.updateMany({
    where: { id: { in: instances.map((i) => i.id) } },
    data: { strategyGroupId: plan.id, ...(plan.strategyType ? { strategyType: plan.strategyType } : {}) },
  });

  const legs = (plan.legs as unknown as PlanLeg[]) ?? [];
  for (const i of instances) {
    if (!i.journalTrade) continue;
    const planned = legs.find((l) => l.callPut === i.callPut && Number(l.strike) === i.strike?.toNumber() && (l.side === "SELL") === (i.longShort === "SHORT"));
    await tx.journalTrade.update({
      where: { id: i.journalTrade.id },
      data: {
        ...(plan.thesis ? { thesisNotes: plan.thesis } : {}),
        ...(plan.targetPrice != null ? { targetPrice: plan.targetPrice } : {}),
        ...(plan.stopPrice != null ? { stopPrice: plan.stopPrice } : {}),
        ...(planned?.delta != null && Number.isFinite(planned.delta) ? { entryDelta: planned.delta.toFixed(4) } : {}),
        marketEnvironmentAtEntry: plan.marketEnvironmentAtEntry,
        environmentScoreAtEntry: plan.environmentScoreAtEntry,
        humanAIAlignmentAtEntry: plan.humanAIAlignmentAtEntry,
        routineCompletedAtEntry: plan.routineCompletedAtEntry,
      },
    });
  }

  // Screenshots and notes already on the fill join the plan's.
  const moving = oldKeys.filter((k) => k !== plan.id);
  if (moving.length) {
    await tx.journalAttachment.updateMany({ where: { accountId: plan.accountId, tradeKey: { in: moving } }, data: { tradeKey: plan.id } });
    await tx.journalNote.updateMany({ where: { accountId: plan.accountId, tradeKey: { in: moving } }, data: { tradeKey: plan.id } });
  }

  // How the fill compared with the plan, per unit of the trade.
  const net = instances.reduce(
    (s, i) => s + i.ledgerEntries.reduce((t, e) => t + (e.type === "PREMIUM_CREDIT" ? 1 : -1) * Math.abs(e.amount.toNumber()), 0),
    0
  );
  const perUnit = net / (100 * plan.quantity);
  const filledAt = instances.map((i) => i.journalTrade?.entryDateTime ?? i.createdAt).sort((a, b) => a.getTime() - b.getTime())[0] ?? new Date();
  const legText = instances
    .map((i) => {
      const t = i.journalTrade;
      const qty = i.quantity.toNumber();
      const px = t?.entryPrice?.toNumber();
      return `${i.longShort === "SHORT" ? "Sold" : "Bought"} ${qty} ${i.underlying.symbol} ${i.strike?.toNumber()}${i.callPut === "CALL" ? "C" : "P"}${px != null ? ` @ ${fmt(px)}` : ""}`;
    })
    .join(", ");
  const limit = plan.limitPrice.toNumber();
  await tx.journalNote.create({
    data: {
      accountId: plan.accountId,
      tradeKey: plan.id,
      kind: "ENTRY",
      occurredAt: filledAt,
      body: `**Filled at Schwab:** ${legText}.\n\nPlanned ${priceText(limit)}, filled ${priceText(perUnit)} (${perUnit - limit >= 0 ? "+" : "−"}${fmt(Math.abs(perUnit - limit))} vs plan).`,
    },
  });
  await tx.tradePlan.update({ where: { id: plan.id }, data: { status: "FILLED", filledAt, suggestion: Prisma.DbNull } });
  return { legs: instances.length };
}
