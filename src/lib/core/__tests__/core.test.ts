import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
import { costPerShare, drawOldestFirst, lossTopUps, lotProgress, oldestUnspent, sharesForPct } from "../math";
import { isWheelShape, shapeOverride } from "../wheelEligible";
import { isInterest } from "@/lib/schwab/sync";

describe("which trades are wheel income", () => {
  it("counts calls, puts and credit spreads; the rest is speculation", () => {
    expect(isWheelShape("COVERED_CALL", 1, true)).toBe(true);
    expect(isWheelShape("SHORT_PUT", 1, true)).toBe(true);
    expect(isWheelShape(null, 1, true)).toBe(true); // naked call, 70 shares
    expect(isWheelShape("BULL_PUT_SPREAD", 2, false)).toBe(true); // its long leg too
    expect(isWheelShape("BEAR_CALL_SPREAD", 2, true)).toBe(true);
    expect(isWheelShape(null, 1, false)).toBe(false); // long call or put
    for (const t of ["BULL_CALL_SPREAD", "BEAR_PUT_SPREAD", "IRON_CONDOR", "IRON_BUTTERFLY", "TIME_SPREAD", "LEAP_CALL"] as const) {
      expect(isWheelShape(t, 2, true)).toBe(false);
    }
    expect(isWheelShape(null, 2, true)).toBe(false); // an unrecognized multi-leg order
    expect(shapeOverride("BULL_PUT_SPREAD")).toBeNull();
    expect(shapeOverride("IRON_CONDOR")).toBe("SPECULATION");
  });
});

describe("cost per share", () => {
  it("takes every dollar of wheel income off what the shares cost you", () => {
    // 100 at $50, $500 of premium: $45 a share whatever the premium was used for.
    expect(costPerShare({ boughtCost: 5000, soldProceeds: 0, wheelIncome: 500, shares: 100, taxBasis: 5000 })).toMatchObject({
      cashIn: 4500,
      yourCostPerShare: 45,
      taxBasisPerShare: 50,
    });
    // The $500 bought 10 more shares at $50: 110 shares, your money still $5,000.
    expect(costPerShare({ boughtCost: 5500, soldProceeds: 0, wheelIncome: 500, shares: 110, taxBasis: 5500 }).yourCostPerShare).toBeCloseTo(45.45, 2);
  });

  it("nets called-away proceeds, and shows the result once nothing is held", () => {
    // Bought 100 at $50, called away at $55, $300 premium, then put-assigned 100 at $48.
    const reentered = costPerShare({ boughtCost: 5000 + 4800, soldProceeds: 5500, wheelIncome: 300, shares: 100, taxBasis: 4800 });
    expect(reentered.yourCostPerShare).toBe(40);
    expect(costPerShare({ boughtCost: 5000, soldProceeds: 5500, wheelIncome: 300, shares: 0, taxBasis: 0 })).toMatchObject({ yourCostPerShare: null, result: 800 });
  });
});

describe("goals", () => {
  it("turns a % of the account into shares at today's price, rounded up to a 100-share lot", () => {
    expect(sharesForPct(10, 32_875, 36.65)).toBe(100); // $3,287 → 90 shares → 100
    expect(sharesForPct(25, 32_875, 36.65)).toBe(300); // 224 → 300
    expect(sharesForPct(10, 0, 36.65)).toBe(0);
  });

  it("measures progress in 100-share lots", () => {
    expect(lotProgress(250, 300)).toEqual({ lotsHeld: 2, lotsGoal: 3, toNextLot: 50 });
    expect(lotProgress(200, null)).toEqual({ lotsHeld: 2, lotsGoal: null, toNextLot: 100 });
  });
});

describe("premium bookkeeping", () => {
  it("tops up a loss that would take the premium below $0, in date order", () => {
    const tops = lossTopUps([
      { key: "a", at: 1, amount: 100, income: true },
      { key: "spend", at: 2, amount: -80, income: false },
      { key: "b", at: 3, amount: -50, income: true }, // 20 left − 50 → 30 from cash
      { key: "c", at: 4, amount: -10, income: true }, // from cash entirely
    ]);
    expect([...tops]).toEqual([
      ["b", 30],
      ["c", 10],
    ]);
  });

  it("spends the oldest premium first, or the split chosen", () => {
    const sources = [
      { underlyingId: "SE", available: 400, oldest: 2 },
      { underlyingId: "ZETA", available: 300, oldest: 1 },
    ];
    expect(drawOldestFirst(sources, 500)).toEqual([
      { underlyingId: "ZETA", amount: 300 },
      { underlyingId: "SE", amount: 200 },
    ]);
    expect(drawOldestFirst(sources, 500, { SE: 450, ZETA: 50 })).toEqual([
      { underlyingId: "SE", amount: 400 },
      { underlyingId: "ZETA", amount: 50 },
    ]);
    expect(oldestUnspent([{ at: 1, amount: 100 }, { at: 5, amount: 100 }], 100)).toBe(5);
  });
});

describe("Schwab interest vs dividends", () => {
  it("files bank and sweep interest as interest", () => {
    expect(isInterest("BANK INT 091625-101525 SCHWAB BANK")).toBe(true);
    expect(isInterest("SCHWAB1 INT 05/28-06/28")).toBe(true);
    expect(isInterest("QUALIFIED DIVIDEND · KO")).toBe(false);
    expect(isInterest("ORDINARY DIV")).toBe(false);
  });
});
