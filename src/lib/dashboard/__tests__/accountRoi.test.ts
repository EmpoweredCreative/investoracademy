import { describe, expect, it } from "vitest";
import { roiForMonth, startValue, type RoiAccount } from "../accountRoi";

const acct = (o: Partial<RoiAccount>): RoiAccount => ({
  id: "a",
  name: "Margin",
  valueNow: 33_000,
  snapshots: {},
  deposits: {},
  income: {},
  ...o,
});

describe("startValue", () => {
  it("uses the recorded start-of-month value when there is one", () => {
    expect(startValue(acct({ snapshots: { "2026-09": 30_000 } }), "2026-09", "2026-10")).toEqual({ value: 30_000, estimated: false });
  });

  it("estimates from today's value, taking out deposits made since", () => {
    // 2,000 deposited in September and 1,000 in October came in after September started.
    const a = acct({ deposits: { "2026-09": 2_000, "2026-10": 1_000 } });
    expect(startValue(a, "2026-09", "2026-10")).toEqual({ value: 30_000, estimated: true });
  });

  it("anchors on the next recorded month when one exists", () => {
    const a = acct({ snapshots: { "2026-10": 31_000 }, deposits: { "2026-09": 500, "2026-10": 9_999 } });
    expect(startValue(a, "2026-09", "2026-10").value).toBe(30_500);
  });
});

describe("roiForMonth", () => {
  it("gives each account its own ROI and weights the combined figure by size", () => {
    const m = roiForMonth(
      [
        acct({ id: "m", name: "Margin", snapshots: { "2026-09": 30_000 }, income: { "2026-09": 600 } }),
        acct({ id: "i", name: "IRA", snapshots: { "2026-09": 50_000 }, income: { "2026-09": 500 } }),
      ],
      "2026-09",
      "2026-10"
    );
    expect(m.accounts.map((a) => a.roi)).toEqual([0.02, 0.01]);
    expect(m.roi).toBeCloseTo(1_100 / 80_000);
    expect(m.estimated).toBe(false);
  });

  it("has no ROI without any capital", () => {
    expect(roiForMonth([], "2026-09", "2026-10").roi).toBeNull();
  });
});
