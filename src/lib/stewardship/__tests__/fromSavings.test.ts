import { describe, expect, it } from "vitest";
import { cashEventsFrom } from "../cashEvents";
import { nextDue, summarizeMonth, type PlanLine } from "../plan";

const line = (p: Partial<PlanLine> & Pick<PlanLine, "id" | "group" | "amount">): PlanLine => ({
  name: p.id,
  schedule: "MONTHLY",
  effectiveFrom: "2027-01",
  included: true,
  ...p,
});

describe("bills paid from savings", () => {
  const rent = line({ id: "rent", group: "EXPENSE", amount: 150000, dueDay: 1 });
  // Auto insurance twice a year, next due in March.
  const insurance = line({ id: "ins", group: "EXPENSE", amount: 64000, schedule: "CUSTOM", intervalMonths: 6, dueDay: 14, effectiveFrom: "2027-03", fromSavings: true });
  // Registration every two years.
  const registration = line({ id: "reg", group: "EXPENSE", amount: 7200, schedule: "CUSTOM", intervalMonths: 24, dueDay: 2, effectiveFrom: "2027-08", fromSavings: true });

  it("stay listed in the month they're due but out of the monthly totals", () => {
    const s = summarizeMonth([rent, insurance, registration], [], "2027-03", "2027-03-01");
    expect(s.lines.map((l) => l.lineId)).toEqual(["rent", "ins"]);
    expect(s.lines.find((l) => l.lineId === "ins")!.planned).toBe(64000);
    expect(s.planned.expenses).toBe(150000);
    expect(s.spendingLeft).toBe(150000);
  });

  it("know when they're next due, on their real schedule", () => {
    expect(nextDue(insurance, "2027-01-10")).toBe("2027-03-14");
    expect(nextDue(insurance, "2027-03-15")).toBe("2027-09-14");
    expect(nextDue(registration, "2027-09-01")).toBe("2029-08-02");
  });

  it("aren't a draw on the cash forecast", () => {
    const ev = cashEventsFrom([rent, insurance], [], [], "2027-02-20", 30);
    expect(ev.some((e) => e.label.startsWith("ins"))).toBe(false);
    expect(ev.some((e) => e.label === "rent")).toBe(true);
    // The same bill paid from the budget would be in the forecast.
    expect(cashEventsFrom([{ ...insurance, fromSavings: false }], [], [], "2027-02-20", 30).map((e) => e.date)).toEqual(["2027-03-14"]);
  });
});
