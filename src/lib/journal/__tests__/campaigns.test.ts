import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { buildCampaigns, type CampaignLeg } from "../campaigns";

const D = 86_400_000;
const T0 = Date.parse("2026-09-01T15:00:00Z");
let n = 0;
const leg = (o: Partial<CampaignLeg>): CampaignLeg => ({
  id: `l${n++}`,
  underlyingId: "RUT",
  callPut: "PUT",
  short: true,
  strike: 100,
  quantity: 2,
  expiration: T0 + 30 * D,
  openedAt: T0,
  closedAt: T0 + 10 * D,
  pnl: 50,
  strategyType: null,
  groupId: null,
  ...o,
});

const condor = (openedAt: number, closedAt: number | null, pnl: number, expiration = T0 + 30 * D) => [
  leg({ strike: 2500, short: false, openedAt, closedAt, pnl: -pnl / 4, expiration }),
  leg({ strike: 2550, openedAt, closedAt, pnl: pnl / 2, expiration }),
  leg({ callPut: "CALL", strike: 3150, openedAt, closedAt, pnl: pnl * 0.75, expiration }),
  leg({ callPut: "CALL", strike: 3200, short: false, openedAt, closedAt, pnl: 0, expiration }),
];

describe("buildCampaigns", () => {
  it("counts a four-leg condor once with P/L summed across legs", () => {
    const [c] = buildCampaigns(condor(T0, T0 + 10 * D, 400), new Set());
    expect(c.strategyType).toBe("IRON_CONDOR");
    expect(c.legIds).toHaveLength(4);
    expect(c.pnl).toBeCloseTo(400);
    expect(c.closed).toBe(true);
  });

  it("joins a condor legged in as two credit spreads", () => {
    const put = [leg({ strike: 2550 }), leg({ strike: 2500, short: false, pnl: -10 })];
    const call = [
      leg({ callPut: "CALL", strike: 3150, openedAt: T0 + D, pnl: 60 }),
      leg({ callPut: "CALL", strike: 3200, short: false, openedAt: T0 + D, pnl: -5 }),
    ];
    const out = buildCampaigns([...put, ...call], new Set());
    expect(out).toHaveLength(1);
    expect(out[0].strategyType).toBe("IRON_CONDOR");
    expect(out[0].pnl).toBeCloseTo(95);
  });

  it("pairs several legged-in condors on the same underlying without reusing a spread", () => {
    const pair = (openedAt: number, expiration: number) => [
      leg({ strike: 2550, openedAt, expiration, closedAt: openedAt + 5 * D }),
      leg({ strike: 2500, short: false, openedAt, expiration, closedAt: openedAt + 5 * D }),
      leg({ callPut: "CALL", strike: 3150, openedAt: openedAt + 3_600_000, expiration, closedAt: openedAt + 5 * D }),
      leg({ callPut: "CALL", strike: 3200, short: false, openedAt: openedAt + 3_600_000, expiration, closedAt: openedAt + 5 * D }),
    ];
    const out = buildCampaigns([...pair(T0, T0 + 30 * D), ...pair(T0 + 40 * D, T0 + 70 * D)], new Set());
    expect(out.map((c) => c.strategyType)).toEqual(["IRON_CONDOR", "IRON_CONDOR"]);
  });

  it("chains a rolled condor into one campaign and counts the roll", () => {
    const rollAt = T0 + 12 * D;
    const first = condor(T0, rollAt, -200);
    const second = condor(rollAt + 2_000, T0 + 40 * D, 500, T0 + 60 * D);
    const out = buildCampaigns([...first, ...second], new Set());
    expect(out).toHaveLength(1);
    expect(out[0].rolls).toBe(1);
    expect(out[0].pnl).toBeCloseTo(300);
    expect(out[0].strategyType).toBe("IRON_CONDOR");
  });

  it("keeps a still-open roll as an open campaign", () => {
    const rollAt = T0 + 12 * D;
    const out = buildCampaigns([...condor(T0, rollAt, 100), ...condor(rollAt, null, 0, T0 + 60 * D)], new Set());
    expect(out).toHaveLength(1);
    expect(out[0].closed).toBe(false);
  });

  it("names lone legs instead of leaving them unspecified", () => {
    const out = buildCampaigns(
      [
        leg({ underlyingId: "KO", callPut: "CALL" }),
        leg({ underlyingId: "XYZ", callPut: "CALL", openedAt: T0 + 5 * D }),
        leg({ underlyingId: "AAA", callPut: "CALL", short: false }),
        leg({ underlyingId: "BBB", short: false, openedAt: T0 + 6 * D }),
      ],
      new Set(["KO"])
    );
    expect(out.map((c) => c.strategyType).sort()).toEqual(["COVERED_CALL", "LONG_CALL", "LONG_PUT", "SHORT_CALL"]);
  });

  it("treats short calls against a longer-dated long call as one diagonal", () => {
    const lc = leg({ underlyingId: "UNH", callPut: "CALL", short: false, strike: 420, expiration: T0 + 300 * D, closedAt: null, pnl: null });
    const sc = leg({ underlyingId: "UNH", callPut: "CALL", strike: 420, openedAt: T0 + D, closedAt: T0 + 8 * D, pnl: 120 });
    const out = buildCampaigns([lc, sc], new Set());
    expect(out.every((c) => c.strategyType === "TIME_SPREAD")).toBe(true);
  });

  it("chains a covered call rolled out and up", () => {
    const rollAt = T0 + 20 * D;
    const out = buildCampaigns(
      [
        leg({ underlyingId: "KO", callPut: "CALL", strike: 60, closedAt: rollAt, pnl: -40 }),
        leg({ underlyingId: "KO", callPut: "CALL", strike: 62, openedAt: rollAt + 1_000, closedAt: T0 + 50 * D, pnl: 90 }),
      ],
      new Set(["KO"])
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ strategyType: "COVERED_CALL", rolls: 1, pnl: 50 });
  });
});
