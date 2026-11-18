import { describe, expect, it } from "vitest";
import { matchPlan, type FillLeg, type PlannedLeg } from "../planMatch";
import { toPlanDraft } from "../ticket";
import { knownSector, sectorFromName, trendAlignment, tradeDirection } from "../trend";

const exp = "2026-11-20";
const planAt = new Date("2026-10-20T14:00:00Z").getTime();
const later = planAt + 3600_000;

const condor: PlannedLeg[] = [
  { side: "BUY", ratio: 1, callPut: "PUT", strike: 2500, expiration: exp },
  { side: "SELL", ratio: 1, callPut: "PUT", strike: 2550, expiration: exp },
  { side: "SELL", ratio: 1, callPut: "CALL", strike: 3000, expiration: exp },
  { side: "BUY", ratio: 1, callPut: "CALL", strike: 3050, expiration: exp },
];
const fill = (id: string, side: "BUY" | "SELL", callPut: "CALL" | "PUT", strike: number, quantity = 2, groupKey = "g1", openedAt = later, expiration = exp): FillLeg => ({
  id,
  groupKey,
  side,
  quantity,
  callPut,
  strike,
  expiration,
  openedAt,
});

describe("matchPlan", () => {
  it("links an exact fill, even when the condor was legged in over two orders", () => {
    const fills = [
      fill("a", "BUY", "PUT", 2500, 2, "puts"),
      fill("b", "SELL", "PUT", 2550, 2, "puts"),
      fill("c", "SELL", "CALL", 3000, 2, "calls", later + 864e5),
      fill("d", "BUY", "CALL", 3050, 2, "calls", later + 864e5),
    ];
    expect(matchPlan({ legs: condor, quantity: 2, createdAt: planAt }, fills)).toEqual({ kind: "exact", instanceIds: ["a", "b", "c", "d"] });
  });

  it("adds up partial fills of the same contract", () => {
    const plan = { legs: [{ side: "SELL" as const, ratio: 1, callPut: "PUT" as const, strike: 85, expiration: exp }], quantity: 3, createdAt: planAt };
    const fills = [fill("p1", "SELL", "PUT", 85, 1, "x1"), fill("p2", "SELL", "PUT", 85, 2, "x2")];
    expect(matchPlan(plan, fills)).toEqual({ kind: "exact", instanceIds: ["p1", "p2"] });
  });

  it("ignores fills from before the plan, and a wrong size isn't exact", () => {
    const old = condor.map((l, i) => fill(`o${i}`, l.side, l.callPut, l.strike, 2, "old", planAt - 3 * 864e5));
    expect(matchPlan({ legs: condor, quantity: 2, createdAt: planAt }, old)).toBeNull();
    const short = condor.map((l, i) => fill(`s${i}`, l.side, l.callPut, l.strike, 1));
    const m = matchPlan({ legs: condor, quantity: 2, createdAt: planAt }, short);
    expect(m?.kind).toBe("near");
    expect(m && m.kind === "near" && m.differences).toEqual(["2 planned → 1 filled"]);
  });

  it("suggests a fill whose strikes moved at the last second, saying what changed", () => {
    const moved = [fill("a", "BUY", "PUT", 2490), fill("b", "SELL", "PUT", 2540), fill("c", "SELL", "CALL", 3000), fill("d", "BUY", "CALL", 3050)];
    const m = matchPlan({ legs: condor, quantity: 2, createdAt: planAt }, moved);
    expect(m).toMatchObject({ kind: "near", instanceIds: ["a", "b", "c", "d"] });
    expect(m && m.kind === "near" && m.differences).toEqual([`2500P ${exp} → 2490P ${exp}`, `2550P ${exp} → 2540P ${exp}`]);
  });

  it("doesn't confuse a different trade on the same symbol for the plan", () => {
    const callSpread = [fill("c", "SELL", "CALL", 3000), fill("d", "BUY", "CALL", 3050)];
    expect(matchPlan({ legs: condor, quantity: 2, createdAt: planAt }, callSpread)).toBeNull();
    const farStrikes = [fill("a", "BUY", "PUT", 2200), fill("b", "SELL", "PUT", 2250), fill("c", "SELL", "CALL", 3000), fill("d", "BUY", "CALL", 3050)];
    expect(matchPlan({ legs: condor, quantity: 2, createdAt: planAt }, farStrikes)).toBeNull();
  });
});

describe("toPlanDraft (a read order ticket)", () => {
  it("turns 2-lot legs into 2 × a 1:1 condor with a credit limit", () => {
    const d = toPlanDraft({
      readable: true,
      symbol: "RUTW",
      legs: [
        { side: "BUY", quantity: 2, callPut: "PUT", strike: 2500, expiration: exp },
        { side: "SELL", quantity: 2, callPut: "PUT", strike: 2550, expiration: exp },
        { side: "SELL", quantity: 2, callPut: "CALL", strike: 3000, expiration: exp },
        { side: "BUY", quantity: 2, callPut: "CALL", strike: 3050, expiration: exp },
      ],
      orderType: "NET_CREDIT",
      limitPrice: 3.8,
      timeInForce: "DAY",
      confidence: 0.95,
      unclear: [],
    });
    expect(d).toMatchObject({ symbol: "RUT", quantity: 2, limitPrice: 3.8, strategyType: "IRON_CONDOR" });
    expect(d!.legs.every((l) => l.ratio === 1)).toBe(true);
  });

  it("gives a single bought option a debit, and rejects an unreadable ticket", () => {
    const d = toPlanDraft({
      readable: true,
      symbol: "$UNH",
      legs: [{ side: "BUY", quantity: 1, callPut: "CALL", strike: 420, expiration: "2027-01-15" }],
      orderType: "LIMIT",
      limitPrice: 19.05,
      timeInForce: null,
      confidence: 0.9,
      unclear: [],
    });
    expect(d).toMatchObject({ symbol: "UNH", quantity: 1, limitPrice: -19.05 });
    expect(toPlanDraft({ readable: false, symbol: null, legs: [], orderType: null, limitPrice: null, timeInForce: null, confidence: 0, unclear: ["not a ticket"] })).toBeNull();
  });
});


describe("sector trend", () => {
  it("maps a company's sector to its SPDR ETF, and indexes to their market ETF", () => {
    expect(sectorFromName("Industrials")).toEqual({ etf: "XLI", name: "Industrials", kind: "SECTOR" }); // CAT
    expect(sectorFromName("Consumer Cyclical")?.etf).toBe("XLY"); // AMZN, TSLA
    expect(sectorFromName("Communication Services")?.etf).toBe("XLC"); // GOOGL
    expect(sectorFromName("Shell Companies")).toBeNull();
    expect(knownSector("RUT")).toEqual({ etf: "IWM", name: "Russell 2000", kind: "MARKET" });
    expect(knownSector("$SPX")?.etf).toBe("SPY");
    expect(knownSector("XLE")).toEqual({ etf: "XLE", name: "Energy", kind: "SECTOR" });
    expect(knownSector("CAT")).toBeNull(); // needs a lookup
  });

  it("reads each strategy's direction and whether it goes with the sector", () => {
    expect(tradeDirection("BULL_PUT_SPREAD", [])).toBe("BULLISH");
    expect(tradeDirection("BEAR_CALL_SPREAD", [])).toBe("BEARISH");
    expect(tradeDirection("IRON_CONDOR", [])).toBe("NEUTRAL");
    expect(tradeDirection(null, [{ side: "BUY", callPut: "PUT" }])).toBe("BEARISH");
    expect(tradeDirection(null, [{ side: "SELL", callPut: "CALL" }])).toBe("BEARISH");
    expect(trendAlignment("BULLISH", "BULLISH")).toBe("WITH");
    expect(trendAlignment("BULLISH", "BEARISH")).toBe("AGAINST");
    expect(trendAlignment("NEUTRAL", "BEARISH")).toBe("NEUTRAL");
  });
});
