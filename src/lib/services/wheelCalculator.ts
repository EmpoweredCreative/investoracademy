import { WheelCategory, LedgerType, CallPut, LongShort, Prisma, StrategyType } from "@prisma/client";
import { prisma } from "@/lib/db";
import { BUCKETS, DEFAULT_BUCKET } from "@/lib/buckets";

/** Multiplier for options (1 contract = 100 shares). */
const OPTIONS_MULTIPLIER = 100;

/**
 * Resolve the WheelCategory for a StrategyInstance.
 * Resolution order:
 *   1. Instance override
 *   2. Underlying classification
 *   3. Default = SPECULATION
 */
export async function resolveWheelCategory(instanceId: string): Promise<WheelCategory> {
  const instance = await prisma.strategyInstance.findUniqueOrThrow({
    where: { id: instanceId },
    include: {
      underlying: {
        include: {
          wheelClassification: true,
        },
      },
    },
  });

  if (instance.wheelCategoryOverride) {
    return instance.wheelCategoryOverride;
  }

  if (instance.underlying.wheelClassification) {
    return instance.underlying.wheelClassification.category;
  }

  return DEFAULT_BUCKET;
}

/**
 * Strategy-aware suggestion for wheel category.
 */
export function suggestWheelCategory(
  underlyingCategory: WheelCategory | null,
  callPut: CallPut | null,
  longShort: LongShort | null
): WheelCategory {
  if (underlyingCategory === "CORE") {
    if (longShort === "SHORT") return "CORE";
    if (longShort === "LONG") return "SPECULATION";
  }

  if (underlyingCategory === "RISK_FREE_MONEY") return "RISK_FREE_MONEY";

  return "SPECULATION";
}

interface WheelSlice {
  category: WheelCategory;
  currentValue: Prisma.Decimal;
  targetPct: Prisma.Decimal;
  actualPct: Prisma.Decimal;
  delta: Prisma.Decimal;
}

type RiskLeg = {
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
 * Capital at risk for each open option trade: a strategy group (spread, condor…)
 * or a standalone leg. Instances should be ordered by group so a trade's first
 * leg is its earliest. See calculateOptionRiskByCategory for the reserve rules.
 */
export function openTradeRisks<T extends RiskLeg>(
  openInstances: T[],
  stockLots: { underlyingId: string; remaining: Prisma.Decimal }[]
): { legs: T[]; risk: Prisma.Decimal }[] {
  // Total shares owned per underlying (for covered-call check)
  const sharesByUnderlying = new Map<string, Prisma.Decimal>();
  for (const lot of stockLots) {
    const current = sharesByUnderlying.get(lot.underlyingId) ?? new Prisma.Decimal(0);
    sharesByUnderlying.set(lot.underlyingId, current.plus(lot.remaining));
  }

  const isShortCallCovered = (underlyingId: string, contractQty: Prisma.Decimal): boolean => {
    const shares = sharesByUnderlying.get(underlyingId);
    if (!shares) return false;
    const sharesNeeded = contractQty.mul(OPTIONS_MULTIPLIER);
    return shares.gte(sharesNeeded);
  };

  const trades: { legs: T[]; risk: Prisma.Decimal }[] = [];

  // Ungrouped long options that can back an ungrouped short of the same type
  // (same underlying, expiring no earlier). Each long contract covers one short.
  const longPool = openInstances
    .filter((x) => !x.strategyGroupId && x.longShort === "LONG" && x.strike != null)
    .map((x) => ({ inst: x, left: x.quantity.toNumber() }));
  const takeLongCover = (short: T): Prisma.Decimal | null => {
    const need = short.quantity.toNumber();
    const match = longPool.find(
      (l) =>
        l.left >= need &&
        l.inst.underlyingId === short.underlyingId &&
        l.inst.callPut === short.callPut &&
        (!short.expiration || !l.inst.expiration || l.inst.expiration >= short.expiration)
    );
    if (!match) return null;
    match.left -= need;
    return match.inst.strike;
  };

  const processedGroupIds = new Set<string | null>();

  for (let i = 0; i < openInstances.length; i++) {
    const inst = openInstances[i];
    const gid = inst.strategyGroupId;

    if (gid && processedGroupIds.has(gid)) continue;

    let risk: Prisma.Decimal;
    const qty = inst.quantity;
    const mult = new Prisma.Decimal(OPTIONS_MULTIPLIER);

    if (gid) {
      const group = openInstances.filter((x) => x.strategyGroupId === gid);
      processedGroupIds.add(gid);

      const strategyType = inst.strategyType;

      if (strategyType === "BULL_PUT_SPREAD" || strategyType === "BEAR_PUT_SPREAD") {
        const puts = group.filter((x) => x.callPut === "PUT");
        const shortPut = puts.find((x) => x.longShort === "SHORT");
        const longPut = puts.find((x) => x.longShort === "LONG");
        if (shortPut?.strike != null && longPut?.strike != null) {
          const width = shortPut.strike.gt(longPut.strike)
            ? shortPut.strike.minus(longPut.strike)
            : longPut.strike.minus(shortPut.strike);
          risk = width.mul(mult).mul(qty);
        } else {
          risk = new Prisma.Decimal(0);
        }
      } else if (strategyType === "BEAR_CALL_SPREAD" || strategyType === "BULL_CALL_SPREAD") {
        const calls = group.filter((x) => x.callPut === "CALL");
        const shortCall = calls.find((x) => x.longShort === "SHORT");
        const longCall = calls.find((x) => x.longShort === "LONG");
        if (shortCall?.strike != null && longCall?.strike != null) {
          const width = longCall.strike.gt(shortCall.strike)
            ? longCall.strike.minus(shortCall.strike)
            : shortCall.strike.minus(longCall.strike);
          risk = width.mul(mult).mul(qty);
        } else {
          risk = new Prisma.Decimal(0);
        }
      } else if (strategyType === "IRON_CONDOR" || strategyType === "IRON_BUTTERFLY" || strategyType === "SHORT_STRANGLE") {
        const puts = group.filter((x) => x.callPut === "PUT");
        const calls = group.filter((x) => x.callPut === "CALL");
        const shortPut = puts.find((x) => x.longShort === "SHORT");
        const longPut = puts.find((x) => x.longShort === "LONG");
        const shortCall = calls.find((x) => x.longShort === "SHORT");
        const longCall = calls.find((x) => x.longShort === "LONG");

        let putSide = new Prisma.Decimal(0);
        let callSide = new Prisma.Decimal(0);

        if (shortPut?.strike != null) {
          if (longPut?.strike != null) {
            const putWidth = shortPut.strike.gt(longPut.strike)
              ? shortPut.strike.minus(longPut.strike)
              : longPut.strike.minus(shortPut.strike);
            putSide = putWidth.mul(mult).mul(qty);
          } else {
            putSide = shortPut.strike.mul(mult).mul(qty);
          }
        }

        if (shortCall?.strike != null) {
          const callCovered = inst.underlyingId ? isShortCallCovered(inst.underlyingId, qty) : false;
          if (callCovered) {
            callSide = new Prisma.Decimal(0);
          } else if (longCall?.strike != null) {
            const callWidth = longCall.strike.gt(shortCall.strike)
              ? longCall.strike.minus(shortCall.strike)
              : shortCall.strike.minus(longCall.strike);
            callSide = callWidth.mul(mult).mul(qty);
          } else {
            callSide = shortCall.strike.mul(mult).mul(qty);
          }
        }

        // Only one side can finish in the money, so brokers hold the wider side, not both.
        // A strangle's short legs are both naked, so it keeps the sum.
        risk = strategyType === "SHORT_STRANGLE" ? putSide.plus(callSide) : Prisma.Decimal.max(putSide, callSide);
      } else {
        risk = new Prisma.Decimal(0);
      }

      trades.push({ legs: group, risk });
    } else {
      // Standalone option
      if (inst.strategyType === "COVERED_CALL") {
        risk = new Prisma.Decimal(0);
      } else if (inst.callPut === "CALL" && inst.longShort === "SHORT" && inst.underlyingId && isShortCallCovered(inst.underlyingId, qty)) {
        risk = new Prisma.Decimal(0);
      } else if (inst.longShort === "SHORT" && (inst.callPut === "PUT" || inst.callPut === "CALL")) {
        const cover = takeLongCover(inst);
        risk = cover
          ? // Diagonal/calendar: only the strike gap is at risk when a later long leg backs the short.
            Prisma.Decimal.max(0, inst.callPut === "CALL" ? cover.minus(inst.strike ?? 0) : (inst.strike ?? new Prisma.Decimal(0)).minus(cover)).mul(mult).mul(qty)
          : (inst.strike ?? new Prisma.Decimal(0)).mul(mult).mul(qty);
      } else {
        risk = new Prisma.Decimal(0);
      }
      trades.push({ legs: [inst], risk });
    }
  }

  return trades;
}

/**
 * Compute capital-at-risk (buying power effect) for open option positions by wheel category.
 * Reserves only the cash that would actually be at risk:
 * - Spreads: reserve spread width only (e.g. bear call spread = 5 points = $500/contract).
 * - Covered calls: reserve 0 when we own enough stock to deliver if assigned.
 * - Iron condor/butterfly: the wider of the put and call spread widths (call side 0 if covered by stock).
 */
export async function calculateOptionRiskByCategory(accountId: string): Promise<{
  byCategory: Map<WheelCategory, Prisma.Decimal>;
  total: Prisma.Decimal;
}> {
  const [openInstances, stockLots] = await Promise.all([
    prisma.strategyInstance.findMany({
      where: { accountId, instrumentType: "OPTION", status: "OPEN" },
      include: {
        underlying: { include: { wheelClassification: true } },
      },
      orderBy: [{ strategyGroupId: "asc" }, { createdAt: "asc" }],
    }),
    prisma.stockLot.findMany({
      where: { accountId, remaining: { not: 0 } },
      select: { underlyingId: true, remaining: true },
    }),
  ]);

  const byCategory = new Map<WheelCategory, Prisma.Decimal>();
  ([...BUCKETS] as WheelCategory[]).forEach((c) =>
    byCategory.set(c, new Prisma.Decimal(0))
  );

  for (const { legs, risk } of openTradeRisks(openInstances, stockLots)) {
    const inst = legs[0];
    const category = inst.wheelCategoryOverride ?? inst.underlying.wheelClassification?.category ?? DEFAULT_BUCKET;
    byCategory.set(category, (byCategory.get(category) ?? new Prisma.Decimal(0)).plus(risk));
  }

  let total = new Prisma.Decimal(0);
  byCategory.forEach((v) => (total = total.plus(v)));
  return { byCategory, total };
}

/**
 * Calculate the Wealth Wheel allocation for an account.
 * MVP uses COST BASIS only (no live pricing).
 * Cash balance uses the manually-entered value on the Account,
 * falling back to ledger-derived balance if not set.
 */
export async function calculateWheel(accountId: string): Promise<{
  slices: WheelSlice[];
  totalValue: Prisma.Decimal;
  cashBalance: Prisma.Decimal;
  cashflowReserve: Prisma.Decimal;
  /** "market" for a synced broker account (adds up to its net liquidation), else "cost". */
  basis: "market" | "cost";
}> {
  // Get the account for manual cash fields
  const account = await prisma.account.findUniqueOrThrow({
    where: { id: accountId },
  });

  // Get wheel targets
  const targets = await prisma.wealthWheelTarget.findMany({
    where: { accountId },
  });

  const targetMap = new Map(targets.map((t) => [t.category, t.targetPct]));

  // Use manually-entered cash balance; fall back to ledger-derived if zero
  const manualCash = account.cashBalance ?? new Prisma.Decimal(0);
  const cashBalance = manualCash.gt(0) ? manualCash : await calculateCashBalance(accountId);
  const cashflowReserve = account.cashflowReserve ?? new Prisma.Decimal(0);

  // Calculate stock holdings and open-option risk by category
  const [classifications, journalTrades, lots, optionRisk] = await Promise.all([
    prisma.wealthWheelClassification.findMany({
      where: { accountId },
    }),
    prisma.journalTrade.findMany({
      where: { accountId, wheelCategoryOverride: { not: null } },
      select: { underlyingId: true, wheelCategoryOverride: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.stockLot.findMany({
      where: { accountId, remaining: { not: 0 } },
      include: { underlying: { select: { currentPrice: true } } },
    }),
    calculateOptionRiskByCategory(accountId),
  ]);

  // A synced broker account is valued like the broker values it: shares at the
  // last price, options at their marks, plus cash, which sums to net liquidation.
  const basis: "market" | "cost" = account.brokerAccountHash && account.lastSyncedAt ? "market" : "cost";

  // Build category map: WealthWheelClassification is the primary source
  const classMap = new Map(
    classifications.map((c) => [c.underlyingId, c.category])
  );

  // For underlyings without a classification, fall back to the most recent
  // journal trade wheelCategoryOverride and auto-create the missing record
  const missingClassifications: { underlyingId: string; category: WheelCategory }[] = [];
  for (const trade of journalTrades) {
    if (!classMap.has(trade.underlyingId) && trade.wheelCategoryOverride) {
      classMap.set(trade.underlyingId, trade.wheelCategoryOverride);
      missingClassifications.push({
        underlyingId: trade.underlyingId,
        category: trade.wheelCategoryOverride,
      });
    }
  }

  // Auto-heal: create missing WealthWheelClassification records so future
  // calculations don't need the fallback
  if (missingClassifications.length > 0) {
    for (const missing of missingClassifications) {
      await prisma.wealthWheelClassification.upsert({
        where: { underlyingId: missing.underlyingId },
        create: {
          accountId,
          underlyingId: missing.underlyingId,
          category: missing.category,
        },
        update: {
          category: missing.category,
        },
      });
    }
  }

  // Aggregate cost basis by wheel category
  const categoryTotals = new Map<WheelCategory, Prisma.Decimal>();
  const categories: WheelCategory[] = [...BUCKETS];
  categories.forEach((c) => categoryTotals.set(c, new Prisma.Decimal(0)));

  for (const lot of lots) {
    const category = classMap.get(lot.underlyingId) ?? DEFAULT_BUCKET;
    const price = basis === "market" && lot.underlying.currentPrice ? lot.underlying.currentPrice : lot.costBasis.div(lot.quantity);
    const lotValue = price.mul(lot.remaining);
    categoryTotals.set(category, (categoryTotals.get(category) ?? new Prisma.Decimal(0)).plus(lotValue));
  }

  // Cash held against open options moves from free money into the option's bucket.
  // On margin the hold can exceed the cash on hand, so the buckets split the cash
  // in proportion to their hold; the wheel never shows more money than exists.
  const cashOnHand = cashBalance.gt(0) ? cashBalance : new Prisma.Decimal(0);
  // A Schwab-linked account reports exactly how much cash is free (option buying power),
  // so the held amount is known; our width-based estimate only sets how it splits by bucket.
  const brokerFree = account.brokerAccountHash && account.syncedBuyingPower != null ? Prisma.Decimal.max(0, account.syncedBuyingPower) : null;
  const held = brokerFree ? Prisma.Decimal.max(0, cashOnHand.minus(brokerFree)) : Prisma.Decimal.min(cashOnHand, optionRisk.total);
  const scale = optionRisk.total.gt(0) ? held.div(optionRisk.total) : new Prisma.Decimal(0);
  let heldForOptions = new Prisma.Decimal(0);
  optionRisk.byCategory.forEach((riskAmount, category) => {
    if (riskAmount.gt(0)) {
      const share = riskAmount.mul(scale);
      heldForOptions = heldForOptions.plus(share);
      categoryTotals.set(category, (categoryTotals.get(category) ?? new Prisma.Decimal(0)).plus(share));
    }
  });

  // Open options' net mark (long value minus what it costs to buy back the shorts),
  // split the same way as the cash held for them; Speculation if nothing is held.
  if (basis === "market" && account.syncedOptionValue && !account.syncedOptionValue.isZero()) {
    const optionValue = account.syncedOptionValue;
    if (optionRisk.total.gt(0)) {
      optionRisk.byCategory.forEach((riskAmount, category) => {
        if (riskAmount.gt(0)) {
          const part = optionValue.mul(riskAmount).div(optionRisk.total);
          categoryTotals.set(category, (categoryTotals.get(category) ?? new Prisma.Decimal(0)).plus(part));
        }
      });
    } else {
      categoryTotals.set("SPECULATION", (categoryTotals.get("SPECULATION") ?? new Prisma.Decimal(0)).plus(optionValue));
    }
  }

  // RISK_FREE_MONEY = whatever cash isn't held against open options
  categoryTotals.set(
    "RISK_FREE_MONEY",
    (categoryTotals.get("RISK_FREE_MONEY") ?? new Prisma.Decimal(0)).plus(cashOnHand.minus(heldForOptions))
  );
  // A linked futures account (a hedge) is risk management money at market value.
  if (basis === "market" && account.syncedFuturesValue && !account.syncedFuturesValue.isZero()) {
    categoryTotals.set("RISK_FREE_MONEY", categoryTotals.get("RISK_FREE_MONEY")!.plus(account.syncedFuturesValue));
  }

  // Compute totals
  let totalValue = new Prisma.Decimal(0);
  categoryTotals.forEach((v) => (totalValue = totalValue.plus(v)));

  const slices: WheelSlice[] = categories.map((category) => {
    const currentValue = categoryTotals.get(category) ?? new Prisma.Decimal(0);
    const targetPct = targetMap.get(category) ?? new Prisma.Decimal(0);
    const actualPct = totalValue.gt(0) ? currentValue.div(totalValue).mul(100) : new Prisma.Decimal(0);
    const delta = actualPct.minus(targetPct);

    return { category, currentValue, targetPct, actualPct, delta };
  });

  return { slices, totalValue, cashBalance, cashflowReserve, basis };
}

/**
 * Derive cash balance from ledger entries.
 */
export async function calculateCashBalance(accountId: string): Promise<Prisma.Decimal> {
  const entries = await prisma.ledgerEntry.findMany({
    where: { accountId },
    select: { type: true, amount: true },
  });

  let balance = new Prisma.Decimal(0);
  for (const entry of entries) {
    switch (entry.type) {
      case LedgerType.PREMIUM_CREDIT:
      case LedgerType.STOCK_SELL:
        balance = balance.plus(entry.amount);
        break;
      case LedgerType.PREMIUM_DEBIT:
      case LedgerType.STOCK_BUY:
      case LedgerType.FEE:
        balance = balance.minus(entry.amount);
        break;
      case LedgerType.ADJUSTMENT:
      case LedgerType.CASH_DEPOSIT:
      case LedgerType.DIVIDEND:
      case LedgerType.INTEREST:
        balance = balance.plus(entry.amount); // Can be positive or negative
        break;
    }
  }

  return balance;
}
