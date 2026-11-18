import { describe, expect, it } from "vitest";
import { balanceOn, debtProgress } from "../debtReduction";
import { scoreboard } from "../scoreboard";
import { investingYear } from "../investing";

const truck = {
  readings: [
    { date: "2026-10-07", balance: 18_490.89 }, // entered by hand
    { date: "2026-11-16", balance: 17_581.58 }, // from the bank
  ],
  now: { date: "2026-11-16", balance: 17_581.58, estimated: false },
};

describe("balanceOn", () => {
  it("uses a reading within 3 days", () => {
    expect(balanceOn(truck, "2026-10-05")).toBe(18_490.89);
  });
  it("draws a line between readings", () => {
    // Oct 31 is 24 of the 40 days from Oct 7 to Nov 16.
    expect(balanceOn(truck, "2026-10-31")).toBeCloseTo(18_490.89 - (909.31 * 24) / 40, 2);
  });
  it("doesn't guess before the first reading", () => {
    expect(balanceOn(truck, "2026-09-30")).toBeNull();
  });
});

describe("debtProgress", () => {
  const heloc = {
    readings: [
      { date: "2026-10-07", balance: 57_005.85 },
      { date: "2026-11-16", balance: 57_005.85 },
    ],
    now: { date: "2026-11-16", balance: 57_005.85, estimated: false },
  };

  it("measures paid down since the starting balances", () => {
    const p = debtProgress([truck, heloc], "2026-11");
    expect(p).toMatchObject({ since: "2026-10-07", startTotal: 75_496.74, nowTotal: 74_587.43, sinceStart: 909.31, estimated: false });
  });

  it("only reports months it can see both ends of", () => {
    const p = debtProgress([truck, heloc], "2026-11");
    expect(p.months["2026-10"]).toBeUndefined(); // Sep 30 is before the starting balance
    expect(p.months["2026-11"]).toBeCloseTo((909.31 * 16) / 40, 2); // Oct 31 → now
  });

  it("shows a full month once the bank has readings at both ends", () => {
    const later = {
      readings: [...truck.readings, { date: "2026-12-01", balance: 17_130 }],
      now: { date: "2026-12-10", balance: 17_130, estimated: false },
    };
    const p = debtProgress([later], "2026-12");
    expect(p.months["2026-11"]).toBeCloseTo(18_490.89 - (909.31 * 24) / 40 - 17_130, 2);
  });
});

describe("scoreboard debt reduction card", () => {
  const today = "2026-11-16";
  const base = {
    today,
    year: investingYear({ year: 2026, today, ledger: [], lots: [], dividendHoldings: [] }),
    personalMonthly: 500,
    netWorth: 100_000,
    history: [],
    roiMonths: {},
    debts: [{ balance: 17_581.58, apr: 7.24, payment: 559.77 }],
  };
  const card = (input: Parameters<typeof scoreboard>[0]) => scoreboard(input).stats.find((s) => s.key === "debtReduction")!;

  it("shows paid down since the starting balance until a full month is known", () => {
    const c = card({ ...base, debtProgress: debtProgress([truck], "2026-11") });
    expect(c).toMatchObject({ value: 909.31, period: "Since Oct 7", winning: true, estimated: false });
    expect(c.sub).toContain("$18,491 on Oct 7 → $17,582 now");
  });

  it("switches to last month once it's known", () => {
    const later = {
      readings: [...truck.readings, { date: "2026-12-01", balance: 17_130 }],
      now: { date: "2026-12-10", balance: 17_130, estimated: false },
    };
    const c = card({ ...base, today: "2026-12-10", debtProgress: debtProgress([later], "2026-12") });
    expect(c.period).toBe("November");
    expect(c.value).toBeGreaterThan(0);
    expect(c.winning).toBe(true);
  });

  it("calls debt that grew a loss", () => {
    const grew = { readings: [{ date: "2026-10-07", balance: 1_000 }], now: { date: "2026-11-16", balance: 1_200, estimated: false } };
    expect(card({ ...base, debtProgress: debtProgress([grew], "2026-11") })).toMatchObject({ value: -200, winning: false });
  });
});
