import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { costPerShare, lotProgress, type CostResult, type Source } from "./math";
import { spendableSources } from "./service";

export type CoreGroup = "BUILDING" | "GOAL_REACHED" | "EXITING" | "PAST";

export interface CoreActivity {
  id: string;
  date: string;
  kind: string;
  label: string;
  amount: number;
  /** Spending you can undo. */
  undoable: boolean;
}

export interface CoreStock {
  underlyingId: string;
  symbol: string;
  price: number | null;
  status: "ACTIVE" | "EXITING";
  group: CoreGroup;
  shares: number;
  openOptions: number;
  premiumShares: number;
  goal: { shares: number; pct: number | null; priceAtSet: number | null; setAt: string | null } | null;
  lots: ReturnType<typeof lotProgress>;
  countFrom: string | null;
  income: { calls: number; puts: number; spreads: number; dividends: number; losses: number; total: number; thisYear: number };
  available: number;
  spentOnShares: number;
  takenAsCash: number;
  /** Losses beyond the premium available, paid from cash. */
  lossFromCash: number;
  cost: CostResult & { boughtCost: number; soldProceeds: number; taxBasis: number };
  canBuy: number | null;
  /** What this stock's premium paid for, by stock. */
  paidFor: { symbol: string; amount: number; shares: number }[];
  /** Shares of this stock paid for with premium, by the stock it came from. */
  fundedBy: { symbol: string; amount: number; shares: number }[];
  activity: CoreActivity[];
  /** Running total of wheel income, one point per trade or dividend, oldest first. */
  incomeSeries: IncomePoint[];
}

export type IncomeKind = "CALL" | "PUT" | "SPREAD" | "DIVIDEND";

export interface IncomePoint {
  date: string;
  /** Running total after this one. */
  total: number;
  amount: number;
  label: string;
  kind: IncomeKind;
  /** One key per trade: a spread's legs share it. */
  trade: string;
  /** How the leg ended: EXPIRED, CLOSED, ASSIGNED… (null for a dividend). */
  reason: string | null;
}

export interface UnpaidBuy {
  lotId: string;
  underlyingId: string;
  symbol: string;
  isCore: boolean;
  acquiredAt: string;
  shares: number;
  pricePerShare: number;
  unpaid: number;
}

export interface CoreSummary {
  stocks: CoreStock[];
  totals: { available: number; incomeAllTime: number; incomeThisYear: number; premiumShares: number; costLowered: number };
  unpaidBuys: UnpaidBuy[];
  /** Premium to spend, by stock, oldest first. */
  sources: (Source & { symbol: string })[];
  /** Stocks you hold that aren't core, to mark core. */
  notCore: { underlyingId: string; symbol: string; shares: number }[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Everything the Core page needs, for every stock marked core. */
export async function getCoreSummary(accountId: string, db: Prisma.TransactionClient = prisma): Promise<CoreSummary> {
  const yearStart = new Date(new Date().getFullYear(), 0, 1);
  const underlyings = await db.underlying.findMany({
    where: { accountId, wheelClassification: { category: "CORE" } },
    include: {
      corePlan: true,
      stockLots: { orderBy: { acquiredAt: "asc" } },
      strategyInstances: { where: { status: "OPEN", instrumentType: "OPTION" }, select: { id: true } },
      premiumBucketEntries: {
        orderBy: { occurredAt: "desc" },
        include: { strategyInstance: { select: { callPut: true, strategyType: true, strategyGroupId: true, finalizationReason: true } } },
      },
    },
    orderBy: { symbol: "asc" },
  });

  // Premium that crossed stocks: a SPENT_ON_SHARES entry on one stock paying for another's lot.
  const spends = await db.premiumBucketEntry.findMany({
    where: { accountId, kind: "SPENT_ON_SHARES", stockLotId: { not: null } },
    select: { underlyingId: true, stockLotId: true, amount: true, shares: true, underlying: { select: { symbol: true } } },
  });
  const spendLots = new Map(
    (
      await db.stockLot.findMany({
        where: { id: { in: spends.map((s) => s.stockLotId!) } },
        select: { id: true, underlyingId: true, underlying: { select: { symbol: true } } },
      })
    ).map((l) => [l.id, l])
  );
  const tally = (rows: typeof spends, key: (s: (typeof spends)[number]) => string) => {
    const m = new Map<string, { symbol: string; amount: number; shares: number }>();
    for (const s of rows) {
      const symbol = key(s);
      const t = m.get(symbol) ?? { symbol, amount: 0, shares: 0 };
      t.amount = r2(t.amount - s.amount.toNumber());
      t.shares += s.shares?.toNumber() ?? 0;
      m.set(symbol, t);
    }
    return [...m.values()];
  };

  const stocks: CoreStock[] = underlyings.map((u) => {
    const entries = u.premiumBucketEntries;
    const sum = (pred: (e: (typeof entries)[number]) => boolean) => r2(entries.filter(pred).reduce((s, e) => s + e.amount.toNumber(), 0));
    const premium = (e: (typeof entries)[number]) => e.kind === "PREMIUM_IN";
    const spread = (e: (typeof entries)[number]) => e.strategyInstance?.strategyGroupId != null && e.strategyInstance.strategyType !== "COVERED_CALL" && e.strategyInstance.strategyType !== "SHORT_PUT";
    const isIncome = (e: (typeof entries)[number]) => e.kind === "PREMIUM_IN" || e.kind === "DIVIDEND_IN";
    const income = {
      calls: sum((e) => premium(e) && !spread(e) && e.strategyInstance?.callPut === "CALL"),
      puts: sum((e) => premium(e) && !spread(e) && e.strategyInstance?.callPut === "PUT"),
      spreads: sum((e) => premium(e) && spread(e)),
      dividends: sum((e) => e.kind === "DIVIDEND_IN"),
      losses: sum((e) => premium(e) && e.amount.isNegative()),
      total: sum(isIncome),
      thisYear: sum((e) => isIncome(e) && e.occurredAt >= yearStart),
    };
    const available = sum(() => true);

    const open = u.stockLots.filter((l) => l.remaining.gt(0));
    const shares = open.reduce((s, l) => s + l.remaining.toNumber(), 0);
    const premiumShares = open.reduce((s, l) => s + Math.min(l.premiumFundedQty.toNumber(), l.remaining.toNumber()), 0);
    const bought = u.stockLots.filter((l) => l.quantity.gt(0));
    const boughtCost = bought.reduce((s, l) => s + l.costBasis.toNumber(), 0);
    const soldProceeds = bought.reduce((s, l) => s + l.proceeds.toNumber(), 0);
    const taxBasis = open.reduce((s, l) => s + l.costBasis.div(l.quantity).mul(l.remaining).toNumber(), 0);
    const cost = { ...costPerShare({ boughtCost, soldProceeds, wheelIncome: income.total, shares, taxBasis }), boughtCost, soldProceeds, taxBasis };

    const plan = u.corePlan;
    const status = plan?.status ?? "ACTIVE";
    const goal = plan?.shareGoal ? { shares: plan.shareGoal, pct: plan.goalPct?.toNumber() ?? null, priceAtSet: plan.goalPriceAtSet?.toNumber() ?? null, setAt: plan.goalSetAt?.toISOString() ?? null } : null;
    const group: CoreGroup =
      status === "EXITING"
        ? shares <= 0 && u.strategyInstances.length === 0
          ? "PAST"
          : "EXITING"
        : goal && shares >= goal.shares
          ? "GOAL_REACHED"
          : "BUILDING";
    const price = u.currentPrice?.toNumber() ?? null;

    const label = (e: (typeof entries)[number]) => {
      switch (e.kind) {
        case "PREMIUM_IN":
          return e.note ?? "Premium";
        case "DIVIDEND_IN":
          return "Dividend";
        case "LOSS_FROM_CASH":
          return "Loss paid from cash";
        case "SPENT_ON_SHARES":
          return e.note ?? "Paid for shares";
        case "CASH_OUT":
          return "Taken as cash";
        default:
          return e.note ?? e.kind;
      }
    };

    return {
      underlyingId: u.id,
      symbol: u.symbol,
      price,
      status,
      group,
      shares,
      openOptions: u.strategyInstances.length,
      premiumShares,
      goal,
      lots: lotProgress(shares, goal?.shares ?? null),
      countFrom: plan?.countFrom?.toISOString() ?? null,
      income,
      available,
      spentOnShares: -sum((e) => e.kind === "SPENT_ON_SHARES"),
      takenAsCash: -sum((e) => e.kind === "CASH_OUT"),
      lossFromCash: sum((e) => e.kind === "LOSS_FROM_CASH"),
      cost,
      canBuy: price && price > 0 && available > 0 ? Math.floor(available / price) : null,
      paidFor: tally(spends.filter((s) => s.underlyingId === u.id), (s) => spendLots.get(s.stockLotId!)?.underlying.symbol ?? "?"),
      fundedBy: tally(spends.filter((s) => spendLots.get(s.stockLotId!)?.underlyingId === u.id), (s) => s.underlying.symbol),
      incomeSeries: (() => {
        let total = 0;
        return entries
          .filter((e) => e.kind === "PREMIUM_IN" || e.kind === "DIVIDEND_IN")
          .reverse()
          .map((e) => {
            total = r2(total + e.amount.toNumber());
            const si = e.strategyInstance;
            const kind: IncomeKind = e.kind === "DIVIDEND_IN" ? "DIVIDEND" : spread(e) ? "SPREAD" : si?.callPut === "CALL" ? "CALL" : "PUT";
            return {
              date: e.occurredAt.toISOString(),
              total,
              amount: e.amount.toNumber(),
              label: label(e),
              kind,
              trade: si?.strategyGroupId ?? e.strategyInstanceId ?? e.id,
              reason: si?.finalizationReason ?? null,
            };
          });
      })(),
      activity: entries.slice(0, 40).map((e) => ({
        id: e.id,
        date: e.occurredAt.toISOString(),
        kind: e.kind,
        label: label(e),
        amount: e.amount.toNumber(),
        undoable: e.kind === "SPENT_ON_SHARES" || e.kind === "CASH_OUT",
      })),
    };
  });

  // Recent buys premium hasn't paid for yet, of any stock you hold. Shares that came in with
  // the account's first sync were already owned (bought with your own cash), so they're left out.
  const first = await db.stockLot.findFirst({ where: { accountId }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
  const afterFirstSync = new Date((first?.createdAt.getTime() ?? 0) + 3600_000);
  const since = new Date(Math.max(Date.now() - 120 * 86_400_000, afterFirstSync.getTime()));
  const recent = await db.stockLot.findMany({
    where: { accountId, quantity: { gt: 0 }, remaining: { gt: 0 }, acquiredAt: { gte: since }, createdAt: { gte: afterFirstSync } },
    include: { underlying: { select: { symbol: true, wheelClassification: { select: { category: true } } } } },
    orderBy: { acquiredAt: "desc" },
    take: 25,
  });
  const unpaidBuys = recent
    .map((l) => {
      const perShare = l.costBasis.div(l.quantity).toNumber();
      const unfunded = l.quantity.minus(l.premiumFundedQty).toNumber();
      return {
        lotId: l.id,
        underlyingId: l.underlyingId,
        symbol: l.underlying.symbol,
        isCore: l.underlying.wheelClassification?.category === "CORE",
        acquiredAt: l.acquiredAt.toISOString(),
        shares: unfunded,
        pricePerShare: perShare,
        unpaid: r2(unfunded * perShare),
      };
    })
    .filter((b) => b.unpaid >= 0.01)
    .slice(0, 10);

  const held = await db.underlying.findMany({
    where: { accountId, NOT: { wheelClassification: { category: "CORE" } }, stockLots: { some: { remaining: { gt: 0 } } } },
    select: { id: true, symbol: true, stockLots: { where: { remaining: { gt: 0 } }, select: { remaining: true } } },
    orderBy: { symbol: "asc" },
  });

  const symbolOf = new Map(stocks.map((s) => [s.underlyingId, s.symbol]));
  const sources = (await spendableSources(db, accountId))
    .map((s) => ({ ...s, symbol: symbolOf.get(s.underlyingId) ?? "?" }))
    .sort((a, b) => a.oldest - b.oldest);

  const live = stocks.filter((s) => s.group !== "PAST");
  return {
    stocks,
    totals: {
      available: r2(stocks.reduce((s, x) => s + x.available, 0)),
      incomeAllTime: r2(stocks.reduce((s, x) => s + x.income.total, 0)),
      incomeThisYear: r2(stocks.reduce((s, x) => s + x.income.thisYear, 0)),
      premiumShares: live.reduce((s, x) => s + x.premiumShares, 0),
      costLowered: r2(live.reduce((s, x) => s + x.income.total, 0)),
    },
    unpaidBuys,
    sources,
    notCore: held.map((h) => ({ underlyingId: h.id, symbol: h.symbol, shares: h.stockLots.reduce((s, l) => s + l.remaining.toNumber(), 0) })),
  };
}
