import { describe, expect, it, vi } from "vitest";
import { Prisma, type TradePlan } from "@prisma/client";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { applyPlanToLegs } from "../applyPlan";

const D = (n: number) => new Prisma.Decimal(n);

function fakeTx() {
  const leg = (id: string, cp: "PUT" | "CALL", side: "LONG" | "SHORT", strike: number, premium: number, groupId: string | null) => ({
    id,
    strategyGroupId: groupId,
    underlyingId: "rut",
    callPut: cp,
    longShort: side,
    strike: D(strike),
    quantity: D(2),
    createdAt: new Date("2026-10-21T14:30:00Z"),
    underlying: { symbol: "RUT" },
    ledgerEntries: [{ type: side === "SHORT" ? "PREMIUM_CREDIT" : "PREMIUM_DEBIT", amount: D(premium) }],
    journalTrade: { id: `jt-${id}`, entryPrice: D(premium / 200), entryDateTime: new Date("2026-10-21T14:30:00Z") },
  });
  // A bull put spread Schwab grouped on its own ("schwab-grp-1"); the user picks one leg.
  const instances = [leg("a", "PUT", "SHORT", 2550, 2190, "schwab-grp-1"), leg("b", "PUT", "LONG", 2500, 1690, "schwab-grp-1")];
  const calls: Record<string, unknown[]> = {};
  const rec = (name: string) => vi.fn(async (arg: unknown) => {
    (calls[name] ??= []).push(arg);
    return name === "strategyInstance.findMany" ? ((calls[name].length === 1 ? instances.slice(0, 1) : instances) as unknown) : { count: 1 };
  });
  const tx = {
    strategyInstance: { findMany: rec("strategyInstance.findMany"), updateMany: rec("strategyInstance.updateMany") },
    tradePlan: { count: vi.fn(async () => 0), update: rec("tradePlan.update") },
    journalTrade: { update: rec("journalTrade.update") },
    journalAttachment: { updateMany: rec("journalAttachment.updateMany") },
    journalNote: { updateMany: rec("journalNote.updateMany"), create: rec("journalNote.create") },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, calls };
}

const plan = {
  id: "plan1",
  accountId: "acc",
  underlyingId: "rut",
  status: "DRAFT",
  strategyType: "BULL_PUT_SPREAD",
  legs: [
    { callPut: "PUT", side: "SELL", strike: 2550, delta: -0.16 },
    { callPut: "PUT", side: "BUY", strike: 2500, delta: -0.1 },
  ],
  quantity: 2,
  limitPrice: D(2.4),
  thesis: "RUT holding the 2600 shelf; selling under it.",
  targetPrice: D(1.2),
  stopPrice: null,
  marketEnvironmentAtEntry: "Risk-on",
  environmentScoreAtEntry: 7,
  humanAIAlignmentAtEntry: null,
  routineCompletedAtEntry: true,
} as unknown as TradePlan;

describe("applyPlanToLegs", () => {
  it("makes the plan the trade: shared key, plan thesis, moved media, and a fill note", async () => {
    const { tx, calls } = fakeTx();
    const result = await applyPlanToLegs(tx, plan, ["a"]);

    // Picking one leg takes the whole spread.
    expect(result.legs).toBe(2);
    expect(calls["strategyInstance.updateMany"][0]).toMatchObject({
      where: { id: { in: ["a", "b"] } },
      data: { strategyGroupId: "plan1", strategyType: "BULL_PUT_SPREAD" },
    });
    // The plan's thinking replaces "Imported from Schwab"; each leg gets its planned delta.
    const updates = calls["journalTrade.update"] as { where: { id: string }; data: Record<string, unknown> }[];
    expect(updates[0].data).toMatchObject({ thesisNotes: plan.thesis, routineCompletedAtEntry: true, entryDelta: "-0.1600" });
    expect(updates[1].data).toMatchObject({ entryDelta: "-0.1000" });
    // Screenshots and notes on Schwab's grouping move to the plan's key.
    expect(calls["journalAttachment.updateMany"][0]).toMatchObject({ where: { tradeKey: { in: ["schwab-grp-1"] } }, data: { tradeKey: "plan1" } });
    // Filled 2,190 − 1,690 = $500 for 2 spreads = 2.50 a spread, vs 2.40 planned.
    const note = calls["journalNote.create"][0] as { data: { body: string; kind: string } };
    expect(note.data.kind).toBe("ENTRY");
    expect(note.data.body).toContain("Planned 2.40 credit, filled 2.50 credit (+0.10 vs plan)");
    expect(calls["tradePlan.update"][0]).toMatchObject({ data: { status: "FILLED" } });
  });
});
