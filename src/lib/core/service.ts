import { Prisma } from "@prisma/client";
import { countsAsWheelIncome } from "./wheelEligible";
import { drawOldestFirst, lossTopUps, oldestUnspent, sharesForPct } from "./math";
import { computeNrop, getBucketBalance, getHeldShares, recordWheelIncome } from "@/lib/services/premiumSettlement";

type TxClient = Prisma.TransactionClient;

const D = (n: number | string) => new Prisma.Decimal(n);
const INCOME_KINDS = ["PREMIUM_IN", "DIVIDEND_IN", "LOSS_FROM_CASH"] as const;
const SPEND_KINDS = ["SPENT_ON_SHARES", "CASH_OUT", "ADJUST"] as const;

/**
 * Recompute one stock's wheel income from its history: every closed wheel trade
 * and dividend since it started counting. What you did with the premium
 * (spent on shares, taken as cash) is kept as is.
 */
export async function rebuildStockIncome(tx: TxClient, accountId: string, underlyingId: string) {
  const u = await tx.underlying.findUniqueOrThrow({
    where: { id: underlyingId },
    include: { wheelClassification: true, corePlan: true },
  });
  await tx.premiumBucketEntry.deleteMany({ where: { accountId, underlyingId, kind: { in: [...INCOME_KINDS] } } });
  if (u.wheelClassification?.category !== "CORE") return { trades: 0, dividends: 0 };
  const from = u.corePlan?.countFrom ?? null;

  const closed = await tx.strategyInstance.findMany({
    where: { accountId, underlyingId, instrumentType: "OPTION", status: "FINALIZED", ...(from ? { finalizedAt: { gte: from } } : {}) },
    include: { ledgerEntries: true },
  });
  const trades = closed
    .filter((i) =>
      countsAsWheelIncome({
        longShort: i.longShort,
        strategyType: i.strategyType,
        grouped: i.strategyGroupId != null,
        wheelCategoryOverride: i.wheelCategoryOverride,
        stockCategory: "CORE",
      })
    )
    .map((i) => ({ i, net: computeNrop(i.ledgerEntries), at: i.finalizedAt ?? i.updatedAt }))
    .filter((t) => !t.net.isZero());
  const dividends = await tx.ledgerEntry.findMany({
    where: { accountId, underlyingId, type: "DIVIDEND", ...(from ? { occurredAt: { gte: from } } : {}) },
  });
  const spends = await tx.premiumBucketEntry.findMany({ where: { accountId, underlyingId, kind: { in: [...SPEND_KINDS] } } });

  // A spread's loss is judged on the whole trade: one event per trade, keyed to its last leg.
  const perTrade = new Map<string, { key: string; at: number; amount: number }>();
  for (const t of trades) {
    const k = t.i.strategyGroupId ?? t.i.id;
    const cur = perTrade.get(k);
    const at = t.at.getTime();
    perTrade.set(k, {
      key: !cur || at >= cur.at ? t.i.id : cur.key,
      at: Math.max(at, cur?.at ?? 0),
      amount: (cur?.amount ?? 0) + t.net.toNumber(),
    });
  }
  const topUps = lossTopUps([
    ...[...perTrade.values()].map((t) => ({ ...t, income: true })),
    ...dividends.map((d) => ({ key: d.id, at: d.occurredAt.getTime(), amount: d.amount.toNumber(), income: true })),
    ...spends.map((s) => ({ key: s.id, at: s.occurredAt.getTime(), amount: s.amount.toNumber(), income: false })),
  ]);

  for (const t of trades) {
    const note = `${u.symbol} ${t.i.longShort === "LONG" ? "+" : "−"}${t.i.strike ?? ""}${t.i.callPut === "CALL" ? "C" : "P"}`;
    await tx.premiumBucketEntry.create({
      data: { accountId, underlyingId, strategyInstanceId: t.i.id, kind: "PREMIUM_IN", amount: t.net, occurredAt: t.at, note },
    });
    const top = topUps.get(t.i.id);
    if (top) {
      await tx.premiumBucketEntry.create({
        data: { accountId, underlyingId, strategyInstanceId: t.i.id, kind: "LOSS_FROM_CASH", amount: D(top.toFixed(4)), occurredAt: t.at, note: "Loss beyond the premium available, paid from cash" },
      });
    }
  }
  for (const d of dividends) {
    await tx.premiumBucketEntry.create({
      data: { accountId, underlyingId, ledgerEntryId: d.id, kind: "DIVIDEND_IN", amount: d.amount, occurredAt: d.occurredAt, note: `${u.symbol} dividend` },
    });
    const top = topUps.get(d.id);
    if (top) {
      await tx.premiumBucketEntry.create({
        data: { accountId, underlyingId, kind: "LOSS_FROM_CASH", amount: D(top.toFixed(4)), occurredAt: d.occurredAt, note: "Dividend reversal paid from cash" },
      });
    }
  }
  return { trades: trades.length, dividends: dividends.length };
}

/** Dividends on core stocks that haven't been counted yet (after a sync or import). */
export async function recordNewDividends(tx: TxClient, accountId: string) {
  const fresh = await tx.ledgerEntry.findMany({
    where: {
      accountId,
      type: "DIVIDEND",
      underlying: { wheelClassification: { category: "CORE" } },
      premiumBucketEntry: null,
    },
    include: { underlying: { select: { symbol: true, corePlan: { select: { countFrom: true } } } } },
  });
  for (const d of fresh) {
    const from = d.underlying?.corePlan?.countFrom;
    if (from && d.occurredAt < from) continue;
    await recordWheelIncome(tx, {
      accountId,
      underlyingId: d.underlyingId!,
      kind: "DIVIDEND_IN",
      amount: d.amount,
      occurredAt: d.occurredAt,
      ledgerEntryId: d.id,
      note: `${d.underlying!.symbol} dividend`,
    });
  }
  return fresh.length;
}

/** Each core stock with premium to spend, and when its oldest unspent premium came in. */
export async function spendableSources(tx: TxClient, accountId: string) {
  const entries = await tx.premiumBucketEntry.findMany({
    where: { accountId, underlying: { wheelClassification: { category: "CORE" } } },
    select: { underlyingId: true, kind: true, amount: true, occurredAt: true },
  });
  const by = new Map<string, typeof entries>();
  for (const e of entries) by.set(e.underlyingId, [...(by.get(e.underlyingId) ?? []), e]);
  return [...by].flatMap(([underlyingId, rows]) => {
    const available = rows.reduce((s, r) => s + r.amount.toNumber(), 0);
    if (available <= 0.004) return [];
    const income = rows.filter((r) => r.kind !== "SPENT_ON_SHARES" && r.kind !== "CASH_OUT").map((r) => ({ at: r.occurredAt.getTime(), amount: r.amount.toNumber() }));
    const spent = -rows.filter((r) => r.kind === "SPENT_ON_SHARES" || r.kind === "CASH_OUT").reduce((s, r) => s + r.amount.toNumber(), 0);
    return [{ underlyingId, available, oldest: oldestUnspent(income, spent) ?? 0 }];
  });
}

export class SpendError extends Error {}

/**
 * Mark (part of) a synced buy as paid with premium. Draws oldest premium first,
 * or the split chosen, never more than the lot cost still unpaid. The stock
 * bought becomes core: premium builds long-term holdings.
 */
export async function payForLot(
  tx: TxClient,
  accountId: string,
  input: { lotId: string; amount?: number; split?: Record<string, number> }
) {
  const lot = await tx.stockLot.findFirst({ where: { id: input.lotId, accountId }, include: { underlying: { select: { id: true, symbol: true } } } });
  if (!lot || lot.quantity.lte(0)) throw new SpendError("That purchase wasn't found.");
  const perShare = lot.costBasis.div(lot.quantity);
  const unpaid = lot.quantity.minus(lot.premiumFundedQty).mul(perShare).toNumber();
  if (unpaid <= 0.004) throw new SpendError("That purchase is already paid with premium.");

  const sources = await spendableSources(tx, accountId);
  const total = sources.reduce((s, x) => s + x.available, 0);
  const want = Math.min(input.amount ?? unpaid, unpaid, input.split ? Infinity : total);
  let draws = drawOldestFirst(sources, want, input.split);
  // A chosen split can't add up to more than the purchase.
  let over = draws.reduce((s, d) => s + d.amount, 0) - unpaid;
  if (over > 0.004) {
    draws = draws.map((d) => {
      const cut = Math.min(d.amount, over);
      over -= cut;
      return { ...d, amount: Math.round((d.amount - cut) * 100) / 100 };
    }).filter((d) => d.amount > 0);
  }
  const paid = draws.reduce((s, d) => s + d.amount, 0);
  if (paid <= 0) throw new SpendError("There's no premium available to spend.");

  const symbols = new Map((await tx.underlying.findMany({ where: { id: { in: draws.map((d) => d.underlyingId) } }, select: { id: true, symbol: true } })).map((u) => [u.id, u.symbol]));
  const occurredAt = new Date();
  for (const d of draws) {
    const shares = D(d.amount).div(perShare).toDecimalPlaces(4, Prisma.Decimal.ROUND_DOWN);
    await tx.premiumBucketEntry.create({
      data: {
        accountId,
        underlyingId: d.underlyingId,
        stockLotId: lot.id,
        kind: "SPENT_ON_SHARES",
        amount: D(d.amount).neg(),
        shares,
        price: perShare,
        occurredAt,
        note: `Paid for ${shares.toDecimalPlaces(2).toString()} ${lot.underlying.symbol} shares`,
      },
    });
  }
  const funded = Prisma.Decimal.min(lot.quantity, lot.premiumFundedQty.plus(D(paid).div(perShare)));
  await tx.stockLot.update({
    where: { id: lot.id },
    data: { premiumFundedQty: funded.toDecimalPlaces(4), fundedBy: funded.gte(lot.quantity.minus(0.0001)) ? "PREMIUM" : "MIXED" },
  });
  await markCore(tx, accountId, lot.underlying.id);
  return { paid, shares: D(paid).div(perShare).toNumber(), symbol: lot.underlying.symbol, from: draws.map((d) => ({ symbol: symbols.get(d.underlyingId) ?? "", amount: d.amount })) };
}

/** Take some of a core stock's premium out as cash. */
export async function takeAsCash(tx: TxClient, accountId: string, underlyingId: string, amount: number) {
  const available = (await getBucketBalance(tx, accountId, underlyingId)).toNumber();
  const take = Math.round(Math.min(amount, available) * 100) / 100;
  if (take <= 0) throw new SpendError("There's no premium available on that stock.");
  await tx.premiumBucketEntry.create({
    data: { accountId, underlyingId, kind: "CASH_OUT", amount: D(take).neg(), occurredAt: new Date(), note: "Taken as cash" },
  });
  return { taken: take };
}

/** Undo spending: a "paid with premium" tag (all its sources) or a cash-out. */
export async function undoSpend(tx: TxClient, accountId: string, entryId: string) {
  const entry = await tx.premiumBucketEntry.findFirst({ where: { id: entryId, accountId, kind: { in: ["SPENT_ON_SHARES", "CASH_OUT"] } } });
  if (!entry) throw new SpendError("Nothing to undo.");
  if (entry.kind === "CASH_OUT" || !entry.stockLotId) {
    await tx.premiumBucketEntry.delete({ where: { id: entry.id } });
    return;
  }
  // A purchase may have drawn on several stocks at once; undo them together.
  const siblings = await tx.premiumBucketEntry.findMany({
    where: { accountId, kind: "SPENT_ON_SHARES", stockLotId: entry.stockLotId, occurredAt: entry.occurredAt },
  });
  const lot = await tx.stockLot.findUniqueOrThrow({ where: { id: entry.stockLotId } });
  const back = siblings.reduce((s, e) => s.plus(e.shares ?? 0), D(0));
  const funded = Prisma.Decimal.max(0, lot.premiumFundedQty.minus(back));
  await tx.stockLot.update({ where: { id: lot.id }, data: { premiumFundedQty: funded, fundedBy: funded.lte(0.0001) ? "CASH" : "MIXED" } });
  await tx.premiumBucketEntry.deleteMany({ where: { id: { in: siblings.map((s) => s.id) } } });
}

/** File a stock as core (it keeps any settings it had) and count its history. */
export async function markCore(tx: TxClient, accountId: string, underlyingId: string) {
  const current = await tx.wealthWheelClassification.findUnique({ where: { underlyingId } });
  if (current?.category === "CORE") return false;
  await tx.wealthWheelClassification.upsert({
    where: { underlyingId },
    create: { accountId, underlyingId, category: "CORE" },
    update: { category: "CORE" },
  });
  await rebuildStockIncome(tx, accountId, underlyingId);
  return true;
}

export interface CoreSettingsInput {
  core: boolean;
  status?: "ACTIVE" | "EXITING";
  shareGoal?: number | null;
  goalPct?: number | null;
  countFrom?: string | null;
}

/** Save a stock's core settings; marking or unmarking core, or moving countFrom, recounts its history. */
export async function saveCoreSettings(tx: TxClient, accountId: string, underlyingId: string, input: CoreSettingsInput) {
  const u = await tx.underlying.findFirst({ where: { id: underlyingId, accountId }, include: { corePlan: true, wheelClassification: true } });
  if (!u) throw new SpendError("That stock wasn't found.");
  if (!input.core) {
    await tx.wealthWheelClassification.upsert({
      where: { underlyingId },
      create: { accountId, underlyingId, category: "SPECULATION" },
      update: { category: "SPECULATION" },
    });
    await rebuildStockIncome(tx, accountId, underlyingId);
    return;
  }

  const data: Prisma.CorePlanUncheckedUpdateInput = {};
  if (input.status) data.status = input.status;
  if (input.status === "EXITING") Object.assign(data, { shareGoal: null, goalPct: null, goalPriceAtSet: null, goalSetAt: null, goalReachedAt: null });
  if (input.goalPct != null && input.status !== "EXITING") {
    const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { syncedNetLiq: true } });
    const price = u.currentPrice?.toNumber() ?? 0;
    const shares = sharesForPct(input.goalPct, account.syncedNetLiq?.toNumber() ?? 0, price);
    if (!shares) throw new SpendError("Can't work out a % goal without the account value and a price. Enter shares instead.");
    Object.assign(data, { shareGoal: shares, goalPct: D(input.goalPct), goalPriceAtSet: D(price), goalSetAt: new Date(), goalReachedAt: null });
  } else if (input.shareGoal !== undefined && input.status !== "EXITING") {
    const changed = input.shareGoal !== (u.corePlan?.shareGoal ?? null) || u.corePlan?.goalPct != null;
    if (changed) Object.assign(data, { shareGoal: input.shareGoal, goalPct: null, goalPriceAtSet: null, goalSetAt: input.shareGoal ? new Date() : null, goalReachedAt: null });
  }
  const countFrom = input.countFrom === undefined ? undefined : input.countFrom ? new Date(input.countFrom) : null;
  if (countFrom !== undefined) data.countFrom = countFrom;

  await tx.corePlan.upsert({
    where: { underlyingId },
    create: { ...(data as Prisma.CorePlanUncheckedCreateInput), underlyingId },
    update: data,
  });
  const newlyCore = await markCore(tx, accountId, underlyingId);
  const fromMoved = countFrom !== undefined && (countFrom?.getTime() ?? null) !== (u.corePlan?.countFrom?.getTime() ?? null);
  if (!newlyCore && fromMoved) await rebuildStockIncome(tx, accountId, underlyingId);
}

/**
 * After a sync: tell the person once when a stock reaches its share goal. Falling
 * back below it changes nothing; the premium is theirs to direct either way.
 */
export async function checkGoals(tx: TxClient, accountId: string, userId: string) {
  const plans = await tx.corePlan.findMany({
    where: { shareGoal: { not: null }, goalReachedAt: null, status: "ACTIVE", underlying: { accountId, wheelClassification: { category: "CORE" } } },
    include: { underlying: { select: { symbol: true } } },
  });
  for (const plan of plans) {
    const shares = await getHeldShares(tx, accountId, plan.underlyingId);
    if (shares.lt(plan.shareGoal!)) continue;
    await tx.corePlan.update({ where: { id: plan.id }, data: { goalReachedAt: new Date() } });
    await tx.notification.create({
      data: {
        userId,
        accountId,
        title: `${plan.underlying.symbol} reached its goal of ${plan.shareGoal} shares`,
        body: `Its premium is free to build another position. Tag your next buy as "paid with premium" on the Core page.`,
      },
    });
  }
}

/**
 * After a sync: new shares arrived and premium is waiting. Suggest tagging them,
 * and suggest marking a stock core when its first shares arrive.
 */
export async function suggestAfterSync(tx: TxClient, accountId: string, userId: string, since: Date) {
  const fresh = await tx.stockLot.findMany({
    where: { accountId, createdAt: { gte: since }, quantity: { gt: 0 } },
    include: { underlying: { select: { symbol: true, wheelClassification: { select: { category: true } } } } },
  });
  if (!fresh.length) return;
  const available = (await spendableSources(tx, accountId)).reduce((s, x) => s + x.available, 0);
  for (const lot of fresh) {
    const symbol = lot.underlying.symbol;
    const isCore = lot.underlying.wheelClassification?.category === "CORE";
    if (available >= 1) {
      await tx.notification.create({
        data: {
          userId,
          accountId,
          title: `New ${symbol} shares: paid with premium?`,
          body: `You have $${available.toFixed(2)} of premium to spend. Tag this buy on the Core page if premium paid for it.`,
        },
      });
    } else if (!isCore) {
      await tx.notification.create({
        data: { userId, accountId, title: `Mark ${symbol} as a core stock?`, body: `New ${symbol} shares arrived. Mark it core on the Core page to count its covered calls, puts and dividends.` },
      });
    }
  }
}
