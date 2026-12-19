import { describe, expect, it } from "vitest";
import { cashEventsFrom } from "../cashEvents";
import type { PlanLine, Txn } from "../plan";

const line = (p: Partial<PlanLine> & Pick<PlanLine, "id" | "group" | "amount">): PlanLine => ({
  name: p.id,
  schedule: "MONTHLY",
  effectiveFrom: "2026-01",
  included: true,
  ...p,
});

describe("cashEventsFrom", () => {
  it("adds only what is still expected this month and full amounts in later months", () => {
    const rent = line({ id: "rent", group: "EXPENSE", amount: 200000, dueDay: 25 });
    const groceries = line({ id: "groc", group: "EXPENSE", amount: 60000, dueDay: 28 });
    const txns: Txn[] = [{ id: "t1", date: "2026-03-05", amount: -45000, lineId: "groc" }];
    const ev = cashEventsFrom([rent, groceries], txns, [], "2026-03-10", 30);
    expect(ev).toEqual([
      { date: "2026-03-25", amount: -200000, label: "rent", kind: "expense", canBeLate: false },
      { date: "2026-03-28", amount: -15000, label: "groc", kind: "expense", canBeLate: false },
    ]);
  });

  it("counts an invoice's outstanding balance once, replacing the revenue occurrence it supersedes", () => {
    const retainer = line({ id: "ret", group: "INCOME", amount: 100000, dueDay: 20 });
    const inv = { id: "inv1", number: "1001", total: 100000, status: "open", dueOn: "2026-03-20", lineId: "ret", supersedes: "2026-03" };
    const deposit: Txn & { invoiceId: string } = { id: "d1", date: "2026-03-08", amount: 40000, lineId: "ret", invoiceId: "inv1" };
    const ev = cashEventsFrom([retainer], [deposit], [inv], "2026-03-10", 14);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ date: "2026-03-20", amount: 60000, kind: "receivable", canBeLate: true });
  });

  it("shows a payment due earlier this month but not yet seen on the next day", () => {
    const pay = line({ id: "pay", group: "INCOME", amount: 500000, dueDay: 1 });
    const ev = cashEventsFrom([pay], [], [], "2026-03-10", 5);
    expect(ev).toEqual([{ date: "2026-03-11", amount: 500000, label: "pay (expected, not yet seen)", kind: "income", canBeLate: true }]);
  });
});
