import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { regroupPositions } from "../positions";

const exp = new Date("2026-11-20T00:00:00.000Z");
const leg = (id: string, callPut: "CALL" | "PUT", longShort: "LONG" | "SHORT", strike: number, extra: Record<string, unknown> = {}) => ({
  id,
  underlyingId: "rut",
  strategyGroupId: null as string | null,
  strategyType: null as never,
  callPut,
  longShort,
  strike: new Prisma.Decimal(strike),
  expiration: exp,
  quantity: new Prisma.Decimal(2),
  ...extra,
});

describe("regroupPositions", () => {
  it("joins a condor legged in as two separate spreads", () => {
    const out = regroupPositions([
      leg("a", "PUT", "SHORT", 2550, { strategyGroupId: "g1", strategyType: "IRON_CONDOR" }),
      leg("b", "PUT", "LONG", 2500, { strategyGroupId: "g1", strategyType: "IRON_CONDOR" }),
      leg("c", "CALL", "SHORT", 3000, { strategyGroupId: "g2", strategyType: "BEAR_CALL_SPREAD" }),
      leg("d", "CALL", "LONG", 3050, { strategyGroupId: "g2", strategyType: "BEAR_CALL_SPREAD" }),
    ]);
    expect(new Set(out.map((l) => l.strategyGroupId)).size).toBe(1);
    expect(out.every((l) => l.strategyType === "IRON_CONDOR")).toBe(true);
  });

  it("pairs a long call with a short call sold later into a spread", () => {
    const out = regroupPositions([leg("l", "CALL", "LONG", 420), leg("s", "CALL", "SHORT", 430)]);
    expect(out.map((l) => l.strategyType)).toEqual(["BULL_CALL_SPREAD", "BULL_CALL_SPREAD"]);
    expect(out[0].strategyGroupId).toBe(out[1].strategyGroupId);
  });

  it("relabels a condor whose call side was closed, and leaves covered calls and separate shorts alone", () => {
    const out = regroupPositions([
      leg("a", "PUT", "SHORT", 2550, { strategyGroupId: "g1", strategyType: "IRON_CONDOR" }),
      leg("b", "PUT", "LONG", 2500, { strategyGroupId: "g1", strategyType: "IRON_CONDOR" }),
      leg("p", "PUT", "SHORT", 85, { underlyingId: "se", quantity: new Prisma.Decimal(1), strategyType: "SHORT_PUT" }),
      leg("c", "CALL", "SHORT", 99, { underlyingId: "se", quantity: new Prisma.Decimal(1), strategyType: "COVERED_CALL" }),
    ]);
    expect(out.slice(0, 2).map((l) => l.strategyType)).toEqual(["BULL_PUT_SPREAD", "BULL_PUT_SPREAD"]);
    expect(out.slice(2).map((l) => [l.strategyGroupId, l.strategyType])).toEqual([
      [null, "SHORT_PUT"],
      [null, "COVERED_CALL"],
    ]);
  });
});
