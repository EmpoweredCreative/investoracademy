import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { computeNrop, reopenOptionInstance, settleOptionInstance } from "../premiumSettlement";
import { payForLot, takeAsCash, undoSpend } from "@/lib/core/service";

const D = (n: number) => new Prisma.Decimal(n);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose rows keep the fake DB short
type Row = Record<string, any>;

/** Minimal in-memory stand-in for the Prisma transaction client used by settlement and spending. */
function fakeDb(seed: {
  category?: "CORE" | "SPECULATION";
  longShort?: "SHORT" | "LONG";
  strategyType?: string | null;
  grouped?: boolean;
  /** The spread's other leg: still open, or closed with this net already counted. */
  otherLeg?: { status: "OPEN" | "FINALIZED"; net?: number };
  override?: "CORE" | "SPECULATION" | null;
  countFrom?: Date | null;
  credit?: number;
  debit?: number;
  fee?: number;
}) {
  let seq = 0;
  const id = () => `id${++seq}`;
  const underlyings: Row[] = [
    { id: "u1", symbol: "AAPL", currentPrice: D(200), wheelClassification: { category: seed.category ?? "CORE" }, corePlan: { countFrom: seed.countFrom ?? null } },
    { id: "u2", symbol: "KO", currentPrice: D(60), wheelClassification: { category: "SPECULATION" }, corePlan: null },
  ];
  const instance: Row = {
    id: "i1",
    accountId: "a1",
    underlyingId: "u1",
    longShort: seed.longShort ?? "SHORT",
    callPut: "CALL",
    strike: D(210),
    strategyType: seed.strategyType === undefined ? "COVERED_CALL" : seed.strategyType,
    strategyGroupId: seed.grouped ? "g1" : null,
    wheelCategoryOverride: seed.override ?? null,
    status: "OPEN",
  };
  const ledger: Row[] = [
    ...(seed.credit ? [{ type: "PREMIUM_CREDIT", amount: D(seed.credit) }] : []),
    ...(seed.debit ? [{ type: "PREMIUM_DEBIT", amount: D(seed.debit) }] : []),
    ...(seed.fee ? [{ type: "FEE", amount: D(seed.fee) }] : []),
  ];
  const lots: Row[] = [
    { id: "ko1", accountId: "a1", underlyingId: "u2", quantity: D(10), remaining: D(10), costBasis: D(600), premiumFundedQty: D(0), fundedBy: "CASH" },
  ];
  const bucket: Row[] = [];
  const classifications = new Map<string, string>(underlyings.map((u) => [u.id, u.wheelClassification.category]));

  const sum = (rows: Row[], key: string) => rows.reduce((s, r) => s.plus(r[key]), D(0));
  const matches = (row: Row, where: Row = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === "object" && "in" in v) return v.in.includes(row[k]);
      if (k === "underlying") return true;
      return row[k] === v;
    });

  const tx = {
    strategyInstance: {
      findUniqueOrThrow: async () => ({ ...instance, ledgerEntries: ledger, underlying: underlyings[0] }),
      update: async ({ data }: Row) => Object.assign(instance, data),
    },
    premiumBucketEntry: {
      findMany: async ({ where }: Row) => bucket.filter((b) => matches(b, where)),
      findFirst: async ({ where }: Row) => bucket.find((b) => matches(b, where)) ?? null,
      deleteMany: async ({ where }: Row) => {
        for (let i = bucket.length - 1; i >= 0; i--) if (matches(bucket[i], where)) bucket.splice(i, 1);
      },
      delete: async ({ where }: Row) => bucket.splice(bucket.findIndex((b) => b.id === where.id), 1),
      create: async ({ data }: Row) => {
        const row = { id: id(), ...data, amount: D(data.amount) };
        bucket.push(row);
        return row;
      },
      aggregate: async ({ where }: Row) => {
        const rows = bucket.filter((b) => b.underlyingId === where.underlyingId);
        return { _sum: { amount: rows.length ? sum(rows, "amount") : null } };
      },
    },
    stockLot: {
      findFirst: async ({ where }: Row) => {
        const lot = lots.find((l) => l.id === where.id);
        return lot ? { ...lot, underlying: underlyings.find((u) => u.id === lot.underlyingId) } : null;
      },
      findUniqueOrThrow: async ({ where }: Row) => lots.find((l) => l.id === where.id)!,
      update: async ({ where, data }: Row) => Object.assign(lots.find((l) => l.id === where.id)!, data),
    },
    underlying: {
      findMany: async ({ where }: Row) => underlyings.filter((u) => where.id.in.includes(u.id)),
      findUniqueOrThrow: async ({ where }: Row) => underlyings.find((u) => u.id === where.id)!,
    },
    wealthWheelClassification: {
      findUnique: async ({ where }: Row) => ({ category: classifications.get(where.underlyingId) }),
      upsert: async ({ where, update }: Row) => classifications.set(where.underlyingId, update.category),
    },
    ledgerEntry: { findMany: async () => [] },
  };
  if (seed.otherLeg?.net != null) bucket.push({ id: "leg2", underlyingId: "u1", strategyInstanceId: "i2", kind: "PREMIUM_IN", amount: D(seed.otherLeg.net) });
  Object.assign(tx.strategyInstance, {
    findUnique: async () => ({ accountId: "a1", strategyGroupId: instance.strategyGroupId }),
    // A spread's legs; rebuildStockIncome (run when a bought stock becomes core) finds no closed trades.
    findMany: async ({ where }: Row) =>
      where.strategyGroupId ? [{ id: "i1", status: instance.status }, { id: "i2", status: seed.otherLeg?.status ?? "OPEN" }] : [],
  });

  return { tx: tx as unknown as Prisma.TransactionClient, instance, lots, bucket, classifications };
}

const settle = (tx: Prisma.TransactionClient, finalizedAt = new Date(2025, 5, 1)) =>
  settleOptionInstance(tx, { instanceId: "i1", reason: "CLOSED", finalizedAt });

const balance = (bucket: Row[], underlyingId = "u1") =>
  bucket.filter((b) => b.underlyingId === underlyingId).reduce((s, b) => s + b.amount.toNumber(), 0);

describe("computeNrop", () => {
  it("is credits minus debits minus fees", () => {
    const nrop = computeNrop([
      { type: "PREMIUM_CREDIT", amount: D(300) },
      { type: "PREMIUM_DEBIT", amount: D(50) },
      { type: "FEE", amount: D(1.3) },
    ] as never);
    expect(nrop.toNumber()).toBeCloseTo(248.7);
  });
});

describe("settleOptionInstance (wheel income)", () => {
  it("finalizes the trade and adds its net to the core stock", async () => {
    const db = fakeDb({ credit: 300, debit: 50, fee: 2 });
    const result = await settle(db.tx);
    expect(result).toMatchObject({ wheelIncome: true });
    expect(db.instance.status).toBe("FINALIZED");
    expect(balance(db.bucket)).toBe(248);
    expect(db.bucket[0]).toMatchObject({ kind: "PREMIUM_IN", strategyInstanceId: "i1" });
  });

  it("counts a naked call (no label, fewer than 100 shares)", async () => {
    const db = fakeDb({ credit: 120, strategyType: null });
    expect((await settle(db.tx)).wheelIncome).toBe(true);
  });

  it("counts the long leg of a credit spread, so the spread adds its net credit", async () => {
    // Long leg closes first: its cost waits for the short leg instead of being paid from cash.
    const first = fakeDb({ debit: 40, longShort: "LONG", strategyType: "BULL_PUT_SPREAD", grouped: true });
    await settle(first.tx);
    expect(balance(first.bucket)).toBe(-40);
    const both = fakeDb({ debit: 40, longShort: "LONG", strategyType: "BULL_PUT_SPREAD", grouped: true, otherLeg: { status: "FINALIZED", net: 150 } });
    await settle(both.tx);
    expect(balance(both.bucket)).toBe(110);
    expect(both.bucket.some((b) => b.kind === "LOSS_FROM_CASH")).toBe(false);
  });

  it("judges a losing spread on its net once both legs close", async () => {
    const db = fakeDb({ credit: 90, longShort: "LONG", strategyType: "BULL_PUT_SPREAD", grouped: true, otherLeg: { status: "FINALIZED", net: -300 } });
    await settle(db.tx);
    expect(balance(db.bucket)).toBe(0);
    expect(db.bucket.find((b) => b.kind === "LOSS_FROM_CASH")?.amount.toNumber()).toBe(210);
  });

  it("leaves speculation alone: a lone long option, a debit spread, a non-core stock", async () => {
    for (const seed of [
      { debit: 100, longShort: "LONG" as const, strategyType: null },
      { debit: 100, longShort: "LONG" as const, strategyType: "BULL_CALL_SPREAD", grouped: true, override: "SPECULATION" as const },
      { credit: 200, strategyType: "IRON_CONDOR", grouped: true },
      { credit: 200, category: "SPECULATION" as const },
    ]) {
      const db = fakeDb(seed);
      expect((await settle(db.tx)).wheelIncome).toBe(false);
      expect(db.bucket).toHaveLength(0);
    }
  });

  it("ignores trades closed before the stock started counting", async () => {
    const db = fakeDb({ credit: 200, countFrom: new Date(2025, 6, 1) });
    expect((await settle(db.tx)).wheelIncome).toBe(false);
  });

  it("pays a loss bigger than the premium available from cash, so it never goes below $0", async () => {
    const db = fakeDb({ credit: 100, debit: 400 });
    db.bucket.push({ id: "earlier", underlyingId: "u1", kind: "PREMIUM_IN", amount: D(120) });
    await settle(db.tx);
    expect(balance(db.bucket)).toBe(0);
    expect(db.bucket.find((b) => b.kind === "LOSS_FROM_CASH")?.amount.toNumber()).toBe(180);
  });

  it("is idempotent when settled twice, and re-opening removes it all", async () => {
    const db = fakeDb({ credit: 100, debit: 400 });
    await settle(db.tx);
    await settle(db.tx);
    expect(db.bucket.map((b) => b.kind)).toEqual(["PREMIUM_IN", "LOSS_FROM_CASH"]);
    await reopenOptionInstance(db.tx, "i1");
    expect(db.bucket).toHaveLength(0);
    expect(db.instance.status).toBe("OPEN");
  });
});

describe("spending premium", () => {
  it("pays for a synced buy of another stock, tags the lot, and makes that stock core", async () => {
    const db = fakeDb({ credit: 250 });
    await settle(db.tx);
    const res = await payForLot(db.tx, "a1", { lotId: "ko1" });
    expect(res).toMatchObject({ paid: 250, symbol: "KO", from: [{ symbol: "AAPL", amount: 250 }] });
    expect(balance(db.bucket)).toBe(0);
    expect(db.bucket.at(-1)).toMatchObject({ kind: "SPENT_ON_SHARES", underlyingId: "u1", stockLotId: "ko1" });
    expect(db.lots[0].premiumFundedQty.toNumber()).toBeCloseTo(4.1667, 3);
    expect(db.lots[0].fundedBy).toBe("MIXED");
    expect(db.classifications.get("u2")).toBe("CORE");
  });

  it("never pays more than the purchase cost", async () => {
    const db = fakeDb({ credit: 5000 });
    await settle(db.tx);
    await payForLot(db.tx, "a1", { lotId: "ko1" });
    expect(balance(db.bucket)).toBe(4400);
    expect(db.lots[0].fundedBy).toBe("PREMIUM");
    await expect(payForLot(db.tx, "a1", { lotId: "ko1" })).rejects.toThrow("already paid");
  });

  it("undo puts the premium back and clears the tag; cash-outs come off the available premium", async () => {
    const db = fakeDb({ credit: 250 });
    await settle(db.tx);
    await payForLot(db.tx, "a1", { lotId: "ko1", amount: 120 });
    await undoSpend(db.tx, "a1", db.bucket.at(-1)!.id);
    expect(balance(db.bucket)).toBe(250);
    expect(db.lots[0]).toMatchObject({ fundedBy: "CASH" });
    await takeAsCash(db.tx, "a1", "u1", 100);
    expect(balance(db.bucket)).toBe(150);
  });
});
