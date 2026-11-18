import { FinalizationReason, LedgerType, Prisma, WheelCategory } from "@prisma/client";
import { DEFAULT_BUCKET } from "@/lib/buckets";
import { countsAsWheelIncome } from "@/lib/core/wheelEligible";

type TxClient = Prisma.TransactionClient;

const ZERO = new Prisma.Decimal(0);

/**
 * Net Realized Option Profit = Σ PREMIUM_CREDIT − Σ PREMIUM_DEBIT − Σ FEE.
 */
export function computeNrop(entries: { type: LedgerType; amount: Prisma.Decimal }[]): Prisma.Decimal {
  let nrop = ZERO;
  for (const entry of entries) {
    if (entry.type === LedgerType.PREMIUM_CREDIT) nrop = nrop.plus(entry.amount);
    else if (entry.type === LedgerType.PREMIUM_DEBIT) nrop = nrop.minus(entry.amount);
    else if (entry.type === LedgerType.FEE) nrop = nrop.minus(entry.amount);
  }
  return nrop;
}

export async function getHeldShares(tx: TxClient, accountId: string, underlyingId: string) {
  const agg = await tx.stockLot.aggregate({
    where: { accountId, underlyingId, remaining: { gt: 0 } },
    _sum: { remaining: true },
  });
  return agg._sum.remaining ?? ZERO;
}

/** A core stock's premium available to spend. */
export async function getBucketBalance(tx: TxClient, accountId: string, underlyingId: string) {
  const agg = await tx.premiumBucketEntry.aggregate({
    where: { accountId, underlyingId },
    _sum: { amount: true },
  });
  return agg._sum.amount ?? ZERO;
}

/**
 * Add wheel income (premium or a dividend; negative for a loss) to a core stock.
 * A loss bigger than the premium available is paid from cash: a LOSS_FROM_CASH
 * entry tops the balance back up to $0, so later premium isn't used to repay it.
 */
export async function recordWheelIncome(
  tx: TxClient,
  input: {
    accountId: string;
    underlyingId: string;
    kind: "PREMIUM_IN" | "DIVIDEND_IN";
    amount: Prisma.Decimal;
    occurredAt: Date;
    note?: string;
    strategyInstanceId?: string;
    ledgerEntryId?: string;
    /** Legs of a multi-leg trade skip this; the floor applies to the trade's net once every leg has closed. */
    floor?: boolean;
  }
) {
  const { accountId, underlyingId, occurredAt } = input;
  const links = { strategyInstanceId: input.strategyInstanceId ?? null, ledgerEntryId: input.ledgerEntryId ?? null };
  await tx.premiumBucketEntry.create({
    data: { accountId, underlyingId, ...links, kind: input.kind, amount: input.amount, occurredAt, note: input.note },
  });
  if (!input.amount.isNegative() || input.floor === false) return;
  await topUpLoss(tx, accountId, underlyingId, links.strategyInstanceId, occurredAt);
}

async function topUpLoss(tx: TxClient, accountId: string, underlyingId: string, strategyInstanceId: string | null, occurredAt: Date) {
  const balance = await getBucketBalance(tx, accountId, underlyingId);
  if (balance.isNegative()) {
    await tx.premiumBucketEntry.create({
      data: {
        accountId,
        underlyingId,
        strategyInstanceId,
        kind: "LOSS_FROM_CASH",
        amount: balance.neg(),
        occurredAt,
        note: "Loss beyond the premium available, paid from cash",
      },
    });
  }
}

export interface SettlementResult {
  nrop: Prisma.Decimal;
  bucket: WheelCategory;
  /** True when the leg's net went to its core stock as wheel income. */
  wheelIncome: boolean;
}

/**
 * Finalize an option StrategyInstance and, when it's a wheel trade on a core
 * stock, add its net to that stock's wheel income.
 *
 * Every close path (manual BTC/STC/expire/assign, journal close, CSV import, broker sync)
 * goes through here so the accounting stays consistent. Rolls need nothing special:
 * the buyback's loss and the new leg's credit each settle here and net out.
 */
export async function settleOptionInstance(
  tx: TxClient,
  input: { instanceId: string; reason: FinalizationReason; finalizedAt: Date }
): Promise<SettlementResult> {
  const instance = await tx.strategyInstance.findUniqueOrThrow({
    where: { id: input.instanceId },
    include: {
      ledgerEntries: true,
      underlying: { include: { wheelClassification: true, corePlan: true } },
    },
  });

  const nrop = computeNrop(instance.ledgerEntries);

  await tx.strategyInstance.update({
    where: { id: instance.id },
    data: {
      status: "FINALIZED",
      finalizationReason: input.reason,
      finalizedAt: input.finalizedAt,
      realizedOptionProfit: nrop,
    },
  });

  // Re-settling (e.g. edited exit price) must not double count.
  await reverseSettlement(tx, instance.id);

  const stockCategory = instance.underlying.wheelClassification?.category ?? null;
  const bucket = instance.wheelCategoryOverride ?? stockCategory ?? DEFAULT_BUCKET;
  const counts = countsAsWheelIncome({
    longShort: instance.longShort,
    strategyType: instance.strategyType,
    grouped: instance.strategyGroupId != null,
    wheelCategoryOverride: instance.wheelCategoryOverride,
    stockCategory,
  });
  const countFrom = instance.underlying.corePlan?.countFrom;
  const result: SettlementResult = { nrop, bucket, wheelIncome: false };
  if (!counts || nrop.isZero() || (countFrom && input.finalizedAt < countFrom)) return result;

  await recordWheelIncome(tx, {
    accountId: instance.accountId,
    underlyingId: instance.underlyingId,
    kind: "PREMIUM_IN",
    amount: nrop,
    occurredAt: input.finalizedAt,
    strategyInstanceId: instance.id,
    floor: !instance.strategyGroupId,
    note: `${instance.underlying.symbol} ${instance.longShort === "LONG" ? "+" : "−"}${instance.strike ?? ""}${instance.callPut === "CALL" ? "C" : "P"}`,
  });
  // A spread's loss is judged on the whole trade, once its last leg closes.
  if (instance.strategyGroupId) {
    const legs = await tx.strategyInstance.findMany({
      where: { accountId: instance.accountId, strategyGroupId: instance.strategyGroupId },
      select: { id: true, status: true },
    });
    if (legs.every((l) => l.status === "FINALIZED")) {
      const ids = legs.map((l) => l.id);
      await tx.premiumBucketEntry.deleteMany({ where: { strategyInstanceId: { in: ids }, kind: "LOSS_FROM_CASH" } });
      const net = (await tx.premiumBucketEntry.findMany({ where: { strategyInstanceId: { in: ids }, kind: "PREMIUM_IN" } })).reduce(
        (s, e) => s.plus(e.amount),
        ZERO
      );
      if (net.isNegative()) await topUpLoss(tx, instance.accountId, instance.underlyingId, instance.id, input.finalizedAt);
    }
  }
  result.wheelIncome = true;
  return result;
}

/**
 * Undo everything settleOptionInstance did for an instance (used on re-open, edit and delete).
 * Does not change the instance's status; callers decide that.
 */
export async function reverseSettlement(tx: TxClient, instanceId: string) {
  await tx.premiumBucketEntry.deleteMany({ where: { strategyInstanceId: instanceId } });
  // A spread's loss top-up sits on its last leg; it no longer applies once any leg reopens.
  const inst = await tx.strategyInstance.findUnique({ where: { id: instanceId }, select: { accountId: true, strategyGroupId: true } });
  if (inst?.strategyGroupId) {
    await tx.premiumBucketEntry.deleteMany({
      where: { kind: "LOSS_FROM_CASH", strategyInstance: { accountId: inst.accountId, strategyGroupId: inst.strategyGroupId } },
    });
  }
}

/**
 * Re-open a finalized instance: reverse its wheel income and clear finalization fields.
 */
export async function reopenOptionInstance(tx: TxClient, instanceId: string) {
  await reverseSettlement(tx, instanceId);
  await tx.strategyInstance.update({
    where: { id: instanceId },
    data: { status: "OPEN", finalizationReason: null, finalizedAt: null, realizedOptionProfit: null },
  });
}
