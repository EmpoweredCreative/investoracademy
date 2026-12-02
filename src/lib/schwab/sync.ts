import { CallPut, LedgerType, Prisma, StrategyType } from "@prisma/client";
import { prisma } from "@/lib/db";
import { consumeStockLots, createStockLot } from "@/lib/services/fifoLots";
import { checkGoals, recordNewDividends, suggestAfterSync } from "@/lib/core/service";
import { shapeOverride } from "@/lib/core/wheelEligible";
import { settleOptionInstance } from "@/lib/services/premiumSettlement";
import { inferStrategy } from "@/lib/journal/strategy";
import { linkTradePlans } from "@/lib/journal/linkPlans";
import { schwab } from "./client";
import type { SchwabInstrument, SchwabPosition, SchwabTransaction, SchwabTransferItem } from "./types";

type Tx = Prisma.TransactionClient;

const DAY = 24 * 3600_000;
const FIRST_SYNC_LOOKBACK_DAYS = 365;
const INCREMENTAL_OVERLAP_DAYS = 3;
const TX_TYPES = ["TRADE", "RECEIVE_AND_DELIVER", "DIVIDEND_OR_INTEREST", ...CASH_MOVE_TYPES()];

/** Money moving in or out of the account (booked as signed CASH_DEPOSIT). */
function CASH_MOVE_TYPES() {
  return ["ACH_RECEIPT", "ACH_DISBURSEMENT", "CASH_RECEIPT", "CASH_DISBURSEMENT", "ELECTRONIC_FUND", "WIRE_IN", "WIRE_OUT"];
}

export interface SyncResult {
  accountId: string;
  transactionsImported: number;
  transactionsSkipped: number;
  optionsOpened: number;
  optionsClosed: number;
  positionsReconciled: number;
  netLiq: number | null;
  warnings: string[];
}

// ─── Helpers ─────────────────────────────────────────────────

/** Parse an OCC option symbol, e.g. "AAPL  250718C00210000". */
export function parseOccSymbol(symbol: string) {
  const m = symbol.replace(/\s+/g, " ").match(/^([A-Z.$/]+)\s*(\d{6})([CP])(\d{8})$/);
  if (!m) return null;
  const [, root, yymmdd, cp, strike] = m;
  return {
    underlying: root,
    expiration: new Date(Date.UTC(2000 + +yymmdd.slice(0, 2), +yymmdd.slice(2, 4) - 1, +yymmdd.slice(4, 6), 20)),
    callPut: (cp === "C" ? "CALL" : "PUT") as CallPut,
    strike: parseInt(strike, 10) / 1000,
  };
}

function optionDetails(inst: SchwabInstrument) {
  const parsed = parseOccSymbol(inst.symbol);
  const callPut = inst.putCall === "CALL" || inst.putCall === "PUT" ? (inst.putCall as CallPut) : parsed?.callPut;
  return {
    underlying: (inst.underlyingSymbol ?? parsed?.underlying ?? inst.symbol).trim().toUpperCase(),
    callPut: callPut ?? "CALL",
    strike: inst.strikePrice ?? parsed?.strike ?? 0,
    expiration: inst.expirationDate ? new Date(inst.expirationDate) : parsed?.expiration ?? null,
  };
}

const isFee = (item: SchwabTransferItem) => Boolean(item.feeType);
const isOption = (item: SchwabTransferItem) => !isFee(item) && item.instrument?.assetType === "OPTION";
const isEquity = (item: SchwabTransferItem) =>
  !isFee(item) && (item.instrument?.assetType === "EQUITY" || item.instrument?.assetType === "COLLECTIVE_INVESTMENT");

/** Schwab labels bank and sweep interest "BANK INT …" / "SCHWAB1 INT …"; dividends say "DIV" or "dividend". */
export function isInterest(description: string) {
  return /interest|\bINT\b/i.test(description) && !/dividend|\bDIV\b/i.test(description);
}

/** Cash amount of a trade item; Schwab's `cost` is signed (+ credit, − debit). */
function itemCash(item: SchwabTransferItem, multiplier: number) {
  if (typeof item.cost === "number" && item.cost !== 0) return item.cost;
  const qty = item.amount ?? 0;
  return -(qty * (item.price ?? 0) * multiplier);
}

async function upsertUnderlying(tx: Tx, accountId: string, symbol: string, defaultBucket: "CORE" | "SPECULATION") {
  const underlying = await tx.underlying.upsert({
    where: { accountId_symbol: { accountId, symbol } },
    create: { accountId, symbol },
    update: {},
    include: { wheelClassification: true },
  });
  if (!underlying.wheelClassification) {
    await tx.wealthWheelClassification.create({
      data: { accountId, underlyingId: underlying.id, category: defaultBucket },
    });
  }
  return underlying;
}

// inferStrategy lives in a database-free module so the browser (Trading Desk) can use it too.
export { inferStrategy };

// ─── Transactions ────────────────────────────────────────────

async function importTransaction(
  tx: Tx,
  accountId: string,
  t: SchwabTransaction,
  result: SyncResult
): Promise<boolean> {
  const refBase = `schwab:${t.activityId}`;
  const exists = await tx.ledgerEntry.findFirst({
    where: { accountId, externalRef: { startsWith: `${refBase}:` } },
    select: { id: true },
  });
  if (exists) return false;

  const occurredAt = new Date(t.time ?? t.tradeDate ?? Date.now());
  const items = t.transferItems ?? [];

  // Dividends, interest, deposits and withdrawals: one signed cash entry.
  if (t.type === "DIVIDEND_OR_INTEREST" || CASH_MOVE_TYPES().includes(t.type)) {
    const amount = t.netAmount ?? 0;
    if (amount === 0) return false;
    const symbol = items.find((i) => i.instrument?.symbol)?.instrument?.symbol?.trim().toUpperCase();
    const desc = t.description ?? t.type;
    const type =
      t.type !== "DIVIDEND_OR_INTEREST"
        ? LedgerType.CASH_DEPOSIT
        : isInterest(desc)
          ? LedgerType.INTEREST
          : LedgerType.DIVIDEND;
    // A dividend belongs to its stock (core stocks count it as wheel income).
    const paidOn =
      type === LedgerType.DIVIDEND && symbol
        ? await tx.underlying.findUnique({ where: { accountId_symbol: { accountId, symbol } }, select: { id: true } })
        : null;
    await tx.ledgerEntry.create({
      data: {
        accountId,
        underlyingId: paidOn?.id ?? null,
        type,
        amount: new Prisma.Decimal(amount.toFixed(4)),
        occurredAt,
        externalRef: `${refBase}:cash`,
        description: symbol && !desc.toUpperCase().includes(symbol) ? `${desc} · ${symbol}` : desc,
      },
    });
    return true;
  }
  const optionItems = items.filter(isOption);
  const equityItems = items.filter(isEquity);
  const feeTotal = items.filter(isFee).reduce((s, i) => s + Math.abs(i.cost ?? 0), 0);

  const openingLegs = optionItems.filter((i) => i.positionEffect === "OPENING");
  const multiLeg = openingLegs.length > 1;
  const groupId = multiLeg ? `schwab-${t.activityId}` : null;
  let strategyType: StrategyType | null = null;
  if (openingLegs.length > 0) {
    const first = optionDetails(openingLegs[0].instrument!);
    const und = await tx.underlying.findUnique({
      where: { accountId_symbol: { accountId, symbol: first.underlying } },
      include: { stockLots: { where: { remaining: { gt: 0 } } } },
    });
    const shares = und?.stockLots.reduce((s, l) => s + l.remaining.toNumber(), 0) ?? 0;
    strategyType = inferStrategy(
      openingLegs.map((i) => {
        const d = optionDetails(i.instrument!);
        return { callPut: d.callPut, strike: d.strike, short: itemCash(i, 100) > 0 };
      }),
      first.expiration,
      shares
    );
  }

  let firstInstanceId: string | null = null;
  const assignedOrExercised = equityItems.length > 0 && optionItems.some((i) => i.positionEffect !== "OPENING");

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    if (!item.instrument || isFee(item)) continue;
    const ref = `${refBase}:${idx}`;

    if (isOption(item)) {
      const d = optionDetails(item.instrument);
      const qty = Math.abs(item.amount ?? 0);
      const cash = itemCash(item, 100);
      const credit = cash > 0;
      const premium = new Prisma.Decimal(Math.abs(cash));
      const brokerSymbol = item.instrument.symbol;
      const underlying = await upsertUnderlying(tx, accountId, d.underlying, "SPECULATION");
      const describe = `${credit ? "Sold" : "Bought"} ${qty} ${d.underlying} ${d.strike} ${d.callPut} @ ${item.price ?? 0}`;

      if (item.positionEffect === "OPENING") {
        const short = credit;
        const instance = await tx.strategyInstance.create({
          data: {
            accountId,
            underlyingId: underlying.id,
            instrumentType: "OPTION",
            strategyType,
            strategyGroupId: groupId,
            optionAction: short ? "STO" : "BTO",
            callPut: d.callPut,
            longShort: short ? "SHORT" : "LONG",
            strike: new Prisma.Decimal(d.strike),
            expiration: d.expiration,
            quantity: new Prisma.Decimal(qty),
            brokerSymbol,
            // Debit spreads, condors and the like are speculation even on a core stock; credit spreads follow the stock.
            wheelCategoryOverride: multiLeg ? shapeOverride(strategyType) : null,
          },
        });
        firstInstanceId ??= instance.id;
        await tx.ledgerEntry.create({
          data: {
            accountId,
            strategyInstanceId: instance.id,
            type: credit ? LedgerType.PREMIUM_CREDIT : LedgerType.PREMIUM_DEBIT,
            amount: premium,
            occurredAt,
            externalRef: ref,
            description: describe,
          },
        });
        await tx.journalTrade.create({
          data: {
            accountId,
            underlyingId: underlying.id,
            strategyInstanceId: instance.id,
            strike: new Prisma.Decimal(d.strike),
            callPut: d.callPut,
            longShort: short ? "SHORT" : "LONG",
            quantity: qty,
            entryPrice: item.price ?? 0,
            entryDateTime: occurredAt,
            wheelCategoryOverride: multiLeg ? shapeOverride(strategyType) : null,
            thesisNotes: `Imported from Schwab: ${t.description ?? describe}`,
          },
        });
        result.optionsOpened++;
      } else {
        // CLOSING / AUTOMATIC: match FIFO against open instances of the same contract.
        const open = await tx.strategyInstance.findMany({
          where: { accountId, brokerSymbol, status: "OPEN" },
          orderBy: { createdAt: "asc" },
        });
        const target = open[0] ?? null;
        await tx.ledgerEntry.create({
          data: {
            accountId,
            strategyInstanceId: target?.id ?? null,
            type: premium.isZero() ? LedgerType.ADJUSTMENT : credit ? LedgerType.PREMIUM_CREDIT : LedgerType.PREMIUM_DEBIT,
            amount: premium,
            occurredAt,
            externalRef: ref,
            description: premium.isZero() ? `${d.underlying} ${d.strike} ${d.callPut} ${t.description ?? "removed"}` : describe,
          },
        });
        let remaining = qty;
        for (const inst of open) {
          if (remaining <= 0) break;
          const openQty = inst.quantity.minus(inst.closedQuantity).toNumber();
          const take = Math.min(openQty, remaining);
          remaining -= take;
          const closedQuantity = inst.closedQuantity.plus(take);
          await tx.strategyInstance.update({ where: { id: inst.id }, data: { closedQuantity } });
          if (closedQuantity.gte(inst.quantity)) {
            const reason =
              assignedOrExercised ? (inst.longShort === "SHORT" ? "ASSIGNED" : "EXERCISED") : premium.isZero() ? "EXPIRED" : "CLOSED";
            await settleOptionInstance(tx, { instanceId: inst.id, reason, finalizedAt: occurredAt });
            await tx.journalTrade.updateMany({
              where: { strategyInstanceId: inst.id },
              data: { exitPrice: item.price ?? 0, exitDateTime: occurredAt },
            });
            result.optionsClosed++;
          }
        }
        firstInstanceId ??= target?.id ?? null;
      }
    } else if (isEquity(item)) {
      const cash = itemCash(item, 1);
      await upsertUnderlying(tx, accountId, item.instrument.symbol.toUpperCase(), "SPECULATION");
      await tx.ledgerEntry.create({
        data: {
          accountId,
          type: cash < 0 ? LedgerType.STOCK_BUY : LedgerType.STOCK_SELL,
          amount: new Prisma.Decimal(Math.abs(cash)),
          occurredAt,
          externalRef: ref,
          description: `${cash < 0 ? "Bought" : "Sold"} ${Math.abs(item.amount ?? 0)} ${item.instrument.symbol} @ ${item.price ?? 0}`,
        },
      });
    }
  }

  if (feeTotal > 0) {
    await tx.ledgerEntry.create({
      data: {
        accountId,
        strategyInstanceId: firstInstanceId,
        type: LedgerType.FEE,
        amount: new Prisma.Decimal(feeTotal.toFixed(4)),
        occurredAt,
        externalRef: `${refBase}:fee`,
        description: `Commissions & fees · ${t.description ?? t.type}`,
      },
    });
  }

  // Guarantees idempotency even for transactions with nothing we book (e.g. cash sweeps).
  if (items.length === 0 || (optionItems.length === 0 && equityItems.length === 0 && feeTotal === 0)) {
    return false;
  }
  return true;
}

// ─── Buying power effect ─────────────────────────────────────

/**
 * Store Schwab's per-position margin requirement as each open trade's buying
 * power effect (split across trades on the same contract by quantity), and as
 * the margin held for each stock position. Manually entered BPE is kept.
 */
async function recordBuyingPowerEffect(tx: Tx, accountId: string, positions: SchwabPosition[]) {
  for (const p of positions) {
    const req = p.maintenanceRequirement;
    if (req == null || !Number.isFinite(req)) continue;
    if (p.instrument.assetType === "OPTION") {
      const open = await tx.strategyInstance.findMany({
        where: { accountId, instrumentType: "OPTION", status: "OPEN", brokerSymbol: p.instrument.symbol, NOT: { bpeSource: "MANUAL" } },
        select: { id: true, quantity: true, closedQuantity: true },
      });
      const qty = open.reduce((s, i) => s + i.quantity.minus(i.closedQuantity).toNumber(), 0);
      for (const i of open) {
        const share = qty > 0 ? i.quantity.minus(i.closedQuantity).toNumber() / qty : 0;
        await tx.strategyInstance.update({
          where: { id: i.id },
          data: { buyingPowerEffect: new Prisma.Decimal((req * share).toFixed(2)), bpeSource: "SCHWAB" },
        });
      }
    } else if (p.instrument.assetType === "EQUITY" || p.instrument.assetType === "COLLECTIVE_INVESTMENT") {
      await tx.underlying.updateMany({
        where: { accountId, symbol: p.instrument.symbol.trim().toUpperCase() },
        data: { marginRequirement: new Prisma.Decimal(req.toFixed(2)) },
      });
    }
  }
}

// ─── Positions reconcile ─────────────────────────────────────

async function reconcileEquities(tx: Tx, accountId: string, positions: SchwabPosition[], result: SyncResult) {
  const equities = new Map<string, SchwabPosition>();
  for (const p of positions) {
    if (p.instrument.assetType === "EQUITY" || p.instrument.assetType === "COLLECTIVE_INVESTMENT") {
      equities.set(p.instrument.symbol.toUpperCase(), p);
    }
  }

  const underlyings = await tx.underlying.findMany({
    where: { accountId },
    include: { stockLots: { where: { remaining: { gt: 0 } } } },
  });
  const symbols = new Set([...underlyings.map((u) => u.symbol.toUpperCase()), ...equities.keys()]);

  for (const symbol of symbols) {
    const pos = equities.get(symbol);
    const target = pos ? (pos.longQuantity ?? 0) : 0;
    let underlying = underlyings.find((u) => u.symbol.toUpperCase() === symbol);
    if (!underlying && pos) {
      const created = await upsertUnderlying(tx, accountId, symbol, "SPECULATION");
      underlying = { ...created, stockLots: [] };
    }
    if (!underlying) continue;

    const current = underlying.stockLots.reduce((s, l) => s + l.remaining.toNumber(), 0);
    const avg = pos?.averageLongPrice ?? pos?.averagePrice ?? 0;
    const price = pos && target > 0 && pos.marketValue != null ? pos.marketValue / target : avg;

    if (Math.abs(target - current) > 1e-6) {
      if (target > current) {
        const currentCost = underlying.stockLots.reduce((s, l) => s + l.costBasis.div(l.quantity).mul(l.remaining).toNumber(), 0);
        const delta = target - current;
        const lotCost = Math.max(avg * target - currentCost, 0) || delta * avg;
        await createStockLot(
          { accountId, underlyingId: underlying.id, quantity: delta, costBasis: lotCost, acquiredAt: new Date() },
          tx
        );
      } else {
        await consumeStockLots({ accountId, underlyingId: underlying.id, quantity: current - target, sellPrice: price }, tx);
      }
      result.positionsReconciled++;
    }

    if (pos && price > 0) {
      await tx.underlying.update({ where: { id: underlying.id }, data: { currentPrice: new Prisma.Decimal(price) } });
    }
  }
}

async function reconcileOptions(tx: Tx, accountId: string, positions: SchwabPosition[], result: SyncResult) {
  const held = new Map<string, { pos: SchwabPosition; qty: number; short: boolean }>();
  for (const p of positions) {
    if (p.instrument.assetType !== "OPTION") continue;
    const short = (p.shortQuantity ?? 0) > 0;
    held.set(p.instrument.symbol, { pos: p, qty: short ? p.shortQuantity! : p.longQuantity ?? 0, short });
  }

  const open = await tx.strategyInstance.findMany({
    where: { accountId, instrumentType: "OPTION", status: "OPEN", brokerSymbol: { not: null } },
    orderBy: { createdAt: "asc" },
  });

  // Options we hold that predate the transaction window: open them at Schwab's average price.
  for (const [symbol, h] of held) {
    const tracked = open
      .filter((i) => i.brokerSymbol === symbol)
      .reduce((s, i) => s + i.quantity.minus(i.closedQuantity).toNumber(), 0);
    const missing = h.qty - tracked;
    if (missing <= 1e-6) continue;

    const d = optionDetails(h.pos.instrument);
    const underlying = await upsertUnderlying(tx, accountId, d.underlying, "SPECULATION");
    const avg = (h.short ? h.pos.averageShortPrice : h.pos.averageLongPrice) ?? h.pos.averagePrice ?? 0;
    const instance = await tx.strategyInstance.create({
      data: {
        accountId,
        underlyingId: underlying.id,
        instrumentType: "OPTION",
        optionAction: h.short ? "STO" : "BTO",
        callPut: d.callPut,
        longShort: h.short ? "SHORT" : "LONG",
        strike: new Prisma.Decimal(d.strike),
        expiration: d.expiration,
        quantity: new Prisma.Decimal(missing),
        brokerSymbol: symbol,
        notes: "Opened from Schwab position snapshot (trade predates sync window)",
      },
    });
    await tx.ledgerEntry.create({
      data: {
        accountId,
        strategyInstanceId: instance.id,
        type: h.short ? LedgerType.PREMIUM_CREDIT : LedgerType.PREMIUM_DEBIT,
        amount: new Prisma.Decimal((avg * missing * 100).toFixed(4)),
        occurredAt: new Date(),
        externalRef: `schwab:pos:${symbol.replace(/\s+/g, "")}:${instance.id}`,
        description: `${h.short ? "Short" : "Long"} ${missing} ${d.underlying} ${d.strike} ${d.callPut} (position snapshot @ ${avg.toFixed(2)})`,
      },
    });
    await tx.journalTrade.create({
      data: {
        accountId,
        underlyingId: underlying.id,
        strategyInstanceId: instance.id,
        strike: new Prisma.Decimal(d.strike),
        callPut: d.callPut,
        longShort: h.short ? "SHORT" : "LONG",
        quantity: missing,
        entryPrice: avg,
        entryDateTime: new Date(),
        thesisNotes: "Imported from Schwab position snapshot",
      },
    });
    result.optionsOpened++;
  }

  // Open instances Schwab no longer shows were closed without a trade we saw (usually expiry).
  for (const inst of open) {
    if (held.has(inst.brokerSymbol!)) continue;
    await tx.strategyInstance.update({ where: { id: inst.id }, data: { closedQuantity: inst.quantity } });
    const reason = inst.expiration && inst.expiration.getTime() < Date.now() ? "EXPIRED" : "CLOSED";
    await settleOptionInstance(tx, { instanceId: inst.id, reason, finalizedAt: new Date() });
    result.optionsClosed++;
  }
}

// ─── Entry point ─────────────────────────────────────────────

const inFlight = new Map<string, Promise<SyncResult>>();

// ─── Multi-leg grouping ──────────────────────────────────────

export interface OpenLeg {
  id: string;
  underlyingId: string;
  callPut: CallPut;
  strike: number;
  short: boolean;
  quantity: number;
  openedAt: number; // ms
  expiration: Date | null;
}

const SAME_ORDER_MS = 2_000;

/**
 * Schwab reports each leg of a multi-leg order as its own transaction, so
 * spreads arrive as unrelated singles. Legs on the same underlying, opened
 * within a couple of seconds, with the same contract count, are one order.
 * Returns only the clusters that form a recognised multi-leg strategy.
 */
export function groupLegs(legs: OpenLeg[]): { ids: string[]; strategyType: StrategyType }[] {
  const sorted = [...legs].sort((a, b) => a.openedAt - b.openedAt);
  const clusters: OpenLeg[][] = [];
  for (const leg of sorted) {
    const home = clusters.find(
      (c) =>
        c[0].underlyingId === leg.underlyingId &&
        c[0].quantity === leg.quantity &&
        Math.abs(c[c.length - 1].openedAt - leg.openedAt) <= SAME_ORDER_MS
    );
    if (home) home.push(leg);
    else clusters.push([leg]);
  }
  const out: { ids: string[]; strategyType: StrategyType }[] = [];
  for (const c of clusters) {
    if (c.length < 2 || !c.some((l) => l.short) || c.every((l) => l.short && l.callPut === c[0].callPut)) continue;
    const strategyType = inferStrategy(c, c[0].expiration, 0);
    if (strategyType) out.push({ ids: c.map((l) => l.id), strategyType });
  }
  return out;
}

async function groupOpenLegs(tx: Tx, accountId: string) {
  const open = await tx.strategyInstance.findMany({
    where: { accountId, instrumentType: "OPTION", status: "OPEN", strategyGroupId: null, brokerSymbol: { not: null } },
    include: { ledgerEntries: { orderBy: { occurredAt: "asc" }, take: 1, select: { occurredAt: true } } },
  });
  const legs: OpenLeg[] = open
    .filter((i) => i.callPut && i.strike)
    .map((i) => ({
      id: i.id,
      underlyingId: i.underlyingId,
      callPut: i.callPut!,
      strike: i.strike!.toNumber(),
      short: i.longShort === "SHORT",
      quantity: i.quantity.toNumber(),
      openedAt: (i.ledgerEntries[0]?.occurredAt ?? i.createdAt).getTime(),
      expiration: i.expiration,
    }));
  for (const g of groupLegs(legs)) {
    const wheelCategoryOverride = shapeOverride(g.strategyType);
    const data = { strategyGroupId: `schwab-grp-${g.ids[0]}`, strategyType: g.strategyType, wheelCategoryOverride };
    await tx.strategyInstance.updateMany({ where: { id: { in: g.ids } }, data });
    await tx.journalTrade.updateMany({ where: { strategyInstanceId: { in: g.ids } }, data: { wheelCategoryOverride } });
  }

  // Lone short calls against shares you hold are covered calls.
  const lots = await tx.stockLot.findMany({ where: { accountId, remaining: { gt: 0 } }, select: { underlyingId: true, remaining: true } });
  const shares = new Map<string, number>();
  for (const l of lots) shares.set(l.underlyingId, (shares.get(l.underlyingId) ?? 0) + l.remaining.toNumber());
  const grouped = new Set(groupLegs(legs).flatMap((g) => g.ids));
  for (const i of open) {
    if (grouped.has(i.id) || i.strategyType || i.callPut !== "CALL" || i.longShort !== "SHORT") continue;
    if ((shares.get(i.underlyingId) ?? 0) >= i.quantity.toNumber() * 100) {
      await tx.strategyInstance.update({ where: { id: i.id }, data: { strategyType: "COVERED_CALL" } });
    }
  }
}

export function syncSchwabAccount(accountId: string, opts: { full?: boolean } = {}): Promise<SyncResult> {
  const running = inFlight.get(accountId);
  if (running) return running;
  const job = runSync(accountId, opts).finally(() => inFlight.delete(accountId));
  inFlight.set(accountId, job);
  return job;
}

async function runSync(accountId: string, opts: { full?: boolean }): Promise<SyncResult> {
  const account = await prisma.account.findUniqueOrThrow({ where: { id: accountId } });
  if (!account.brokerAccountHash) throw new Error("Account is not linked to Schwab");

  const result: SyncResult = {
    accountId,
    transactionsImported: 0,
    transactionsSkipped: 0,
    optionsOpened: 0,
    optionsClosed: 0,
    positionsReconciled: 0,
    netLiq: null,
    warnings: [],
  };

  try {
    const userId = account.userId;
    const hash = account.brokerAccountHash;
    const end = new Date();
    const start =
      opts.full || !account.lastSyncedAt
        ? new Date(end.getTime() - FIRST_SYNC_LOOKBACK_DAYS * DAY)
        : new Date(account.lastSyncedAt.getTime() - INCREMENTAL_OVERLAP_DAYS * DAY);

    const snapshot = await schwab.account(userId, hash);
    const txLists = await Promise.all(
      TX_TYPES.map((type) =>
        schwab.transactions(userId, hash, start, end, type).catch((err) => {
          result.warnings.push(`${type} transactions: ${err instanceof Error ? err.message : err}`);
          return [];
        })
      )
    );
    const transactions = txLists
      .flat()
      .filter((t) => !t.status || t.status === "VALID")
      .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime() || a.activityId - b.activityId);

    for (const t of transactions) {
      const imported = await prisma.$transaction((tx) => importTransaction(tx, accountId, t, result), { timeout: 30_000 });
      if (imported) result.transactionsImported++;
      else result.transactionsSkipped++;
    }

    const sa = snapshot.securitiesAccount;
    const positions = sa.positions ?? [];
    await prisma.$transaction(
      async (tx) => {
        await reconcileEquities(tx, accountId, positions, result);
        await reconcileOptions(tx, accountId, positions, result);
        // Fills that carry out a journal plan join it before loose legs get grouped.
        await linkTradePlans(tx, accountId, userId);
        await groupOpenLegs(tx, accountId);
        // Core stocks: dividends count as wheel income, goals reached get a notice, and
        // new shares get a "paid with premium?" / "mark as core?" nudge (not on a first, full-history sync).
        await recordNewDividends(tx, accountId);
        await checkGoals(tx, accountId, userId);
        if (account.lastSyncedAt) await suggestAfterSync(tx, accountId, userId, account.lastSyncedAt);
        await recordBuyingPowerEffect(tx, accountId, positions);
      },
      { timeout: 60_000 }
    );

    const bal = sa.currentBalances ?? {};
    const cash = bal.cashBalance ?? bal.totalCash ?? bal.cashAvailableForTrading ?? 0;
    const dayPnl = positions.reduce((s, p) => s + (p.currentDayProfitLoss ?? 0), 0);
    const optionValue = positions
      .filter((p) => p.instrument.assetType === "OPTION")
      .reduce((s, p) => s + (p.marketValue ?? 0), 0);
    // Linked futures (Schwab's API has no futures positions, only this combined total).
    const combined = snapshot.aggregatedBalance?.liquidationValue ?? snapshot.aggregatedBalance?.currentLiquidationValue;
    const futuresValue = combined != null && bal.liquidationValue != null && Math.abs(combined - bal.liquidationValue) >= 0.5 ? combined - bal.liquidationValue : 0;
    const totalNetLiq = bal.liquidationValue != null ? bal.liquidationValue + futuresValue : null;
    result.netLiq = totalNetLiq;

    await prisma.account.update({
      where: { id: accountId },
      data: {
        cashBalance: new Prisma.Decimal(cash + (bal.moneyMarketFund ?? 0)),
        syncedNetLiq: totalNetLiq != null ? new Prisma.Decimal(totalNetLiq.toFixed(4)) : null,
        syncedFuturesValue: new Prisma.Decimal(futuresValue.toFixed(4)),
        // availableFunds is option buying power (cash not held for positions); buyingPower is the
        // margin-inflated stock figure, which overstates what's free for an options trader.
        syncedBuyingPower: (bal.availableFunds ?? bal.buyingPower) != null ? new Prisma.Decimal((bal.availableFunds ?? bal.buyingPower)!) : null,
        syncedDayPnl: new Prisma.Decimal(dayPnl),
        syncedOptionValue: new Prisma.Decimal(optionValue),
        brokerAccountType: sa.type,
        lastSyncedAt: end,
        lastSyncError: result.warnings.length ? result.warnings.join("; ") : null,
        onboardingCompletedAt: account.onboardingCompletedAt ?? end,
      },
    });
    // A sync in the first days of a month records what the account was worth going in (the
    // ROI base). Later in the month the value already includes that month's gains, so skip it.
    if (totalNetLiq != null && end.getUTCDate() <= 5) {
      const month = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
      await prisma.accountValueSnapshot.upsert({
        where: { accountId_month: { accountId, month } },
        create: { accountId, month, value: new Prisma.Decimal(totalNetLiq.toFixed(2)) },
        update: {},
      });
    }

    if (account.brokerConnectionId) {
      await prisma.brokerConnection.update({
        where: { id: account.brokerConnectionId },
        data: { lastSyncAt: end },
      });
    }
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.account.update({ where: { id: accountId }, data: { lastSyncError: message } });
    throw err;
  }
}
