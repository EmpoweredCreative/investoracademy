import { describe, expect, it } from "vitest";
import { autoStyle, buildAllocation, summarizeTrade, type SpecTrade } from "../allocation";

describe("autoStyle", () => {
  it("treats broad index funds as Index, 2%+ yielders as Dividend, the rest as Growth", () => {
    expect(autoStyle("VOO", 0.013)).toBe("CORE");
    expect(autoStyle("KO", 0.031)).toBe("DIVIDEND");
    expect(autoStyle("NVDA", 0.0003)).toBe("GROWTH");
    expect(autoStyle("CRWV", null)).toBe("GROWTH");
  });
});

describe("summarizeTrade", () => {
  const leg = (callPut: "CALL" | "PUT", longShort: "LONG" | "SHORT", strike: number) => ({
    callPut,
    longShort,
    strike,
    quantity: 2,
    expiration: "2026-11-20T00:00:00.000Z",
  });

  it("sizes a credit trade by the reserve held, and names its legs", () => {
    const t = summarizeTrade({
      id: "g1",
      symbol: "RUT",
      strategyType: "IRON_CONDOR",
      legs: [leg("CALL", "SHORT", 3150), leg("CALL", "LONG", 3200), leg("PUT", "SHORT", 2550), leg("PUT", "LONG", 2500)],
      risk: 10_000,
      premium: 870,
    });
    expect(t).toMatchObject({ strategy: "Iron condor", legs: "2× 2,500/2,550P · 3,150/3,200C", value: 10_000, collateral: 10_000 });
  });

  it("sizes a debit spread by its net debit, so one legged in for a credit risks nothing", () => {
    const legs = [{ ...leg("CALL", "LONG", 420), quantity: 1 }, { ...leg("CALL", "SHORT", 430), quantity: 1 }];
    const paid = summarizeTrade({ id: "s", symbol: "SPY", strategyType: "BULL_CALL_SPREAD", legs, risk: 1_000, premium: -515 });
    expect(paid).toMatchObject({ value: 515, collateral: 0 });
    const free = summarizeTrade({ id: "u", symbol: "UNH", strategyType: "BULL_CALL_SPREAD", legs, risk: 1_000, premium: 200 });
    expect(free).toMatchObject({ strategy: "Bull call spread", legs: "1× 420/430C", value: 0, covered: false });
  });

  it("sizes a debit trade by the premium paid, none of it held from cash", () => {
    const t = summarizeTrade({ id: "x", symbol: "UNH", strategyType: null, legs: [{ ...leg("CALL", "LONG", 420), quantity: 1 }], risk: 0, premium: -1_905 });
    expect(t).toMatchObject({ strategy: "Long call", legs: "1× 420C", value: 1_905, collateral: 0 });
  });
});

describe("buildAllocation", () => {
  const holdings = [
    { underlyingId: "a", symbol: "ZETA", value: 6_000, style: "GROWTH" as const },
    { underlyingId: "b", symbol: "VOO", value: 4_000, style: "CORE" as const },
    { underlyingId: "c", symbol: "KO", value: 5_000, style: "DIVIDEND" as const },
  ];
  const trade = (value: number, collateral: number): SpecTrade => ({
    id: `t${value}`,
    symbol: "IWM",
    strategy: "Iron condor",
    legs: "1×",
    expiration: null,
    value,
    collateral,
    premium: collateral ? 100 : -value,
    covered: false,
  });

  it("splits the account's dollars into Core investments and Cash", () => {
    const a = buildAllocation(holdings, 5_000, 0, []);
    expect(a.total).toBe(20_000);
    expect(a.slices.map((s) => [s.key, s.pct])).toEqual([
      ["INVESTMENTS", 0.75],
      ["CASH", 0.25],
    ]);
    const core = a.slices[0];
    // Grouped by style (index, growth, dividend), each stock sized against the account and the group.
    expect(core.holdings.map((h) => h.symbol)).toEqual(["VOO", "ZETA", "KO"]);
    expect(core.holdings[1]).toMatchObject({ pctOfAccount: 0.3, pctOfSlice: 0.4 });
    expect(core.styles.map((s) => [s.style, s.value])).toEqual([
      ["CORE", 4_000],
      ["GROWTH", 6_000],
      ["DIVIDEND", 5_000],
    ]);
  });

  it("keeps all cash, gives Speculation no wedge, and sizes each trade by its risk against the account", () => {
    const a = buildAllocation(holdings, 5_000, 500, [trade(3_000, 3_000), trade(1_000, 0), trade(0, 0), { ...trade(0, 0), id: "cc", covered: true }]);
    expect(a.total).toBe(20_000);
    expect(a.optionValue).toBe(500);
    expect(a.atRisk).toBe(4_000);
    expect(a.committed).toBe(3_000);
    expect(a.slices.find((s) => s.key === "CASH")!.value).toBe(5_000);
    const spec = a.slices.find((s) => s.key === "SPECULATION")!;
    expect(spec.value).toBe(0);
    // Covered calls belong with their shares; every other trade is listed, split by risk.
    expect(spec.trades.map((t) => [t.value, t.pctOfSlice])).toEqual([
      [3_000, 0.75],
      [1_000, 0.25],
      [0, 0],
    ]);
    expect(spec.trades[0].pctOfAccount).toBeCloseTo(3_000 / 20_000);
  });

  it("draws the same way whether options mark up or down, reporting the mark alongside", () => {
    const a = buildAllocation(holdings, 5_000, -1_500, [trade(3_000, 3_000)]);
    expect(a.total).toBe(20_000);
    expect(a.optionValue).toBe(-1_500);
    expect(a.slices.find((s) => s.key === "SPECULATION")).toMatchObject({ value: 0 });
  });
});
