import { describe, expect, it } from "vitest";
import { formatMoney, parseMinor } from "../money";
import { addMonthsYm, dayIn, monthList } from "../months";
import { actualFor, occurrences, plannedFor, summarizeMonth, type PlanLine, type Txn } from "../plan";
import { invoiceState, suggestMatches, type Deposit, type Invoice } from "../receivables";
import { forecastCash, shortfallInsight, type CashEvent } from "../cashForecast";

const line = (p: Partial<PlanLine> & Pick<PlanLine, "id" | "group" | "amount">): PlanLine => ({
  name: p.id,
  schedule: "MONTHLY",
  effectiveFrom: "2026-01",
  included: true,
  ...p,
});

describe("money", () => {
  it("parses spreadsheet and bank formats exactly", () => {
    expect(parseMinor("$1,234.56")).toBe(123456);
    expect(parseMinor("(45.00)")).toBe(-4500);
    expect(parseMinor("-0.10")).toBe(-10);
    expect(parseMinor("12.345")).toBe(1235);
    expect(parseMinor(0.1 + 0.2)).toBe(30);
    expect(parseMinor("")).toBeNull();
    expect(parseMinor("n/a")).toBeNull();
    expect(parseMinor("0")).toBe(0);
  });
  it("formats with a real minus sign", () => {
    expect(formatMoney(-275000)).toBe("−$2,750");
    expect(formatMoney(124000, { sign: true })).toBe("+$1,240");
    expect(formatMoney(null)).toBe("—");
  });
});

describe("month boundaries", () => {
  it("rolls years and clamps days", () => {
    expect(addMonthsYm("2026-12", 1)).toBe("2027-01");
    expect(addMonthsYm("2026-01", -1)).toBe("2025-12");
    expect(dayIn("2027-02", 31)).toBe("2027-02-28");
    expect(dayIn("2028-02", 31)).toBe("2028-02-29");
    expect(monthList("2026-11", "2027-02")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
  });
  it("schedules weekly, biweekly, quarterly and annual items on real dates", () => {
    const weekly = line({ id: "w", group: "EXPENSE", amount: 1000, schedule: "WEEKLY", dueDay: 2, effectiveFrom: "2026-01" });
    expect(occurrences(weekly, "2026-01")).toEqual(["2026-01-02", "2026-01-09", "2026-01-16", "2026-01-23", "2026-01-30"]);
    expect(occurrences(weekly, "2026-02")).toEqual(["2026-02-06", "2026-02-13", "2026-02-20", "2026-02-27"]);
    const biweekly = line({ id: "b", group: "INCOME", amount: 200000, schedule: "BIWEEKLY", dueDay: 2 });
    expect(plannedFor(biweekly, "2026-01")).toBe(600000); // 3 paychecks in Jan 2026
    expect(plannedFor(biweekly, "2026-02")).toBe(400000);
    const quarterly = line({ id: "q", group: "EXPENSE", amount: 30000, schedule: "QUARTERLY" });
    expect(["2026-01", "2026-02", "2026-03", "2026-04"].map((m) => plannedFor(quarterly, m))).toEqual([30000, 0, 0, 30000]);
    const annual = line({ id: "a", group: "EXPENSE", amount: 120000, schedule: "ANNUAL", effectiveFrom: "2026-03" });
    expect(plannedFor(annual, "2026-03")).toBe(120000);
    expect(plannedFor(annual, "2027-03")).toBe(120000);
    expect(plannedFor(annual, "2026-04")).toBe(0);
    const once = line({ id: "o", group: "EXPENSE", amount: 99900, schedule: "ONE_TIME", effectiveFrom: "2026-05" });
    expect(plannedFor(once, "2026-05")).toBe(99900);
    expect(plannedFor(once, "2026-06")).toBe(0);
  });
  it("keeps missing distinct from zero and honors month overrides", () => {
    const unset = line({ id: "u", group: "EXPENSE", amount: null });
    expect(plannedFor(unset, "2026-02")).toBeNull();
    const zero = line({ id: "z", group: "EXPENSE", amount: 0 });
    expect(plannedFor(zero, "2026-02")).toBe(0);
    const overridden = line({ id: "x", group: "EXPENSE", amount: 50000, overrides: { "2026-02": 65000 } });
    expect(plannedFor(overridden, "2026-02")).toBe(65000);
    expect(plannedFor(overridden, "2026-03")).toBe(50000);
  });
});

describe("budget totals (acceptance case 7)", () => {
  const lines: PlanLine[] = [
    line({ id: "pay", group: "INCOME", amount: 750000 }),
    line({ id: "rent", group: "EXPENSE", amount: 300000 }),
    line({ id: "food", group: "EXPENSE", amount: 120000 }),
    line({ id: "car", group: "DEBT_SERVICE", amount: 100000 }),
    line({ id: "invest", group: "ALLOCATION", amount: 100000 }),
  ];
  it("$7,500 income − $5,200 spending − $1,000 investing leaves $1,300 unallocated", () => {
    const s = summarizeMonth(lines, [], "2026-03", "2026-03-01");
    expect(s.planned.income).toBe(750000);
    expect(s.planned.spending).toBe(520000);
    expect(s.planned.surplusBeforeAllocations).toBe(230000);
    expect(s.planned.allocations).toBe(100000);
    expect(s.planned.unallocated).toBe(130000);
  });
  it("counts an investment transfer once, as an allocation, not as spending", () => {
    const txns: Txn[] = [
      { id: "t1", date: "2026-03-01", amount: 750000, lineId: "pay" },
      { id: "t2", date: "2026-03-02", amount: -300000, lineId: "rent" },
      { id: "t3", date: "2026-03-05", amount: -120000, lineId: "food" },
      { id: "t4", date: "2026-03-06", amount: -100000, lineId: "car" },
      { id: "t5", date: "2026-03-07", amount: -100000, lineId: "invest", isTransfer: true },
      // the matching deposit in the brokerage account: an internal move, no line
      { id: "t6", date: "2026-03-07", amount: 100000, lineId: null, isTransfer: true },
    ];
    const s = summarizeMonth(lines, txns, "2026-03", "2026-03-31");
    expect(s.actual.spending).toBe(520000);
    expect(s.actual.allocations).toBe(100000);
    expect(s.actual.unallocated).toBe(130000);
    expect(s.unclassifiedIn).toBe(0);
    expect(s.unclassifiedOut).toBe(0);
    // Cash moved down by exactly the outflows once: 7,500 − 5,200 − 1,000 + 1,000 back in brokerage.
    const net = txns.filter((t) => !t.isTransfer).reduce((a, t) => a + t.amount, 0);
    expect(net).toBe(230000);
  });
  it("forecast never adds a full-month estimate on top of what already happened", () => {
    const txns: Txn[] = [{ id: "g", date: "2026-03-10", amount: -90000, lineId: "food" }];
    const s = summarizeMonth(lines, txns, "2026-03", "2026-03-15");
    const food = s.lines.find((l) => l.lineId === "food")!;
    expect(food.forecast).toBe(120000); // max(actual 900, plan 1,200), not 2,100
    expect(food.remaining).toBe(30000);
    const over: Txn[] = [{ id: "g2", date: "2026-03-10", amount: -150000, lineId: "food" }];
    const s2 = summarizeMonth(lines, over, "2026-03", "2026-03-15");
    expect(s2.lines.find((l) => l.lineId === "food")!.forecast).toBe(150000);
    expect(s2.lines.find((l) => l.lineId === "food")!.remaining).toBe(-30000);
  });
  it("ignores excluded, pending and split-parent records in actuals", () => {
    const txns: Txn[] = [
      { id: "p", date: "2026-03-02", amount: -50000, lineId: "food", isSplitParent: true },
      { id: "c1", date: "2026-03-02", amount: -30000, lineId: "food" },
      { id: "c2", date: "2026-03-02", amount: -20000, lineId: "rent" },
      { id: "x", date: "2026-03-03", amount: -9999, lineId: "food", excluded: true },
      { id: "pend", date: "2026-03-04", amount: -1000, lineId: "food", pending: true },
    ];
    expect(actualFor({ id: "food", group: "EXPENSE" }, "2026-03", txns)).toBe(30000);
    expect(actualFor({ id: "rent", group: "EXPENSE" }, "2026-03", txns)).toBe(20000);
  });
});

describe("receivables (acceptance case 4)", () => {
  const invoice: Invoice = { id: "inv1", number: "1042", customer: "Acme LLC", issuedOn: "2026-03-01", dueOn: "2026-03-31", total: 100000, status: "sent" };
  it("a $400 deposit on a $1,000 invoice leaves $600 outstanding; the next $600 clears it", () => {
    const first: Deposit[] = [{ id: "d1", date: "2026-03-10", amount: 40000, counterparty: "ACME", invoiceId: "inv1" }];
    let s = invoiceState(invoice, first, "2026-03-15");
    expect(s.received).toBe(40000);
    expect(s.outstanding).toBe(60000);
    const both: Deposit[] = [...first, { id: "d2", date: "2026-03-20", amount: 60000, counterparty: "ACME", invoiceId: "inv1" }];
    s = invoiceState(invoice, both, "2026-03-25");
    expect(s.received).toBe(100000);
    expect(s.outstanding).toBe(0);
  });
  it("suggests (never confirms) a match, and treats overdue as still only expected", () => {
    const deposits: Deposit[] = [{ id: "d1", date: "2026-03-10", amount: 40000, counterparty: "Acme LLC" }];
    const m = suggestMatches([invoice], deposits, "2026-03-15");
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ invoiceId: "inv1", depositId: "d1", amount: 40000 });
    expect(deposits[0].invoiceId).toBeUndefined();
    const late = invoiceState(invoice, [], "2026-04-05");
    expect(late.overdue).toBe(true);
    expect(late.outstanding).toBe(100000);
  });
  it("doesn't match a deposit larger than the open balance", () => {
    const deposits: Deposit[] = [{ id: "d9", date: "2026-03-10", amount: 150000, counterparty: "Acme" }];
    expect(suggestMatches([invoice], deposits, "2026-03-15")).toHaveLength(0);
  });
});

describe("cash forecast and the shortfall insight", () => {
  const start = { date: "2026-12-01", balance: 1845000 };
  const events: CashEvent[] = [
    { date: "2026-12-05", amount: -900000, label: "Payroll", kind: "expense" },
    { date: "2026-12-08", amount: 600000, label: "Invoice 1042", kind: "receivable", canBeLate: true },
    { date: "2026-12-10", amount: -1220000, label: "Payroll + taxes", kind: "expense" },
    { date: "2026-12-20", amount: -500000, label: "Rent", kind: "expense" }, // outside 14 days
  ];
  it("matches the brief's example: $18,450 available, $21,200 due, $2,750 short if late", () => {
    const i = shortfallInsight(start, events, 14);
    expect(i.available).toBe(1845000);
    expect(i.due).toBe(2120000);
    expect(i.shortIfLate).toBe(275000);
    expect(i.body).toBe(
      "You have $18,450 available and $21,200 due over the next 14 days. If expected payments arrive late, you could be $2,750 short."
    );
  });
  it("applies only events after the starting balance date", () => {
    const f = forecastCash(start, [{ date: "2026-12-01", amount: -100, label: "already in balance", kind: "expense" }, ...events], 30);
    expect(f.points[0].date).toBe("2026-12-05");
    expect(f.points.at(-1)!.balance).toBe(1845000 - 900000 + 600000 - 1220000 - 500000);
  });
});
