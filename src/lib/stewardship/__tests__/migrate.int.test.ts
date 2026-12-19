import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { makeUser, resetDb } from "@/test/db";
import { ensureMigrated, migrateUser, resolveMigrationItem, rollbackUser } from "../migrate";
import { listBudgets, loadBudget, ownedBudget, updateLine } from "../service";
import { summarizeMonth } from "../plan";

/** Acceptance case 8: two clients with Foundation data, run twice, rollback, retry. */
async function seedClient(label: string) {
  const user = await makeUser(label);
  const u = user.id;
  await prisma.user.update({ where: { id: u }, data: { profileType: "BOTH" } });
  await prisma.incomeSource.create({ data: { userId: u, name: "Paycheck", type: "SALARY", amount: 4000, netAmount: 3000, frequency: "BIWEEKLY" } });
  // Ambiguous: take-home missing.
  await prisma.incomeSource.create({ data: { userId: u, name: "Consulting", type: "SIDE_INCOME", amount: 1000, frequency: "MONTHLY" } });
  await prisma.bill.create({ data: { userId: u, name: "Rent", category: "HOUSING", amount: 1800, frequency: "MONTHLY", dueDay: 1 } });
  await prisma.bill.create({ data: { userId: u, name: "Car insurance", category: "INSURANCE", amount: 600, frequency: "QUARTERLY" } });
  const debt = await prisma.debt.create({
    data: { userId: u, lender: "Ally Auto", type: "AUTO", balance: 12000, balanceAsOf: new Date("2026-09-01"), monthlyPayment: 450 },
  });
  // Already-imported bank payments (SimpleFIN) and a manual one.
  await prisma.debtPayment.create({ data: { userId: u, debtId: debt.id, source: "simplefin", externalId: "bank-1", date: new Date("2026-10-03"), amount: 450, description: "ALLY PAYMENT" } });
  await prisma.debtPayment.create({ data: { userId: u, debtId: debt.id, source: "manual", date: new Date("2026-11-03"), amount: 450, description: "Ally payment (manual)" } });
  // Business P&L across months, with a one-time item.
  await prisma.businessMonth.create({ data: { userId: u, month: new Date("2026-09-01"), revenue: 9000 } });
  await prisma.businessMonth.create({ data: { userId: u, month: new Date("2026-10-01"), revenue: 11000 } });
  await prisma.businessExpense.create({ data: { userId: u, month: new Date("2026-09-01"), name: "Figma", category: "SOFTWARE", amount: 45 } });
  await prisma.businessExpense.create({ data: { userId: u, month: new Date("2026-10-01"), name: "Figma", category: "SOFTWARE", amount: 45 } });
  await prisma.businessExpense.create({ data: { userId: u, month: new Date("2026-10-01"), name: "Laptop", category: "OTHER", amount: 2400, oneTime: true } });
  return { userId: u, debtId: debt.id };
}

describe("Foundation → Stewardship migration", () => {
  beforeEach(resetDb);

  it("migrates two clients separately, idempotently, with reconciled totals and a review path", async () => {
    const a = await seedClient("a");
    const b = await seedClient("b");

    const dry = await migrateUser(a.userId, "dry-run");
    expect(dry.status).toBe("ok");
    expect(await prisma.budget.count()).toBe(0); // a dry run writes no budgets
    expect(dry.counts.IncomeSource).toMatchObject({ source: 2, migrated: 2, review: 1 });
    expect(dry.counts.DebtPayment).toMatchObject({ source: 2, migrated: 2 });
    expect(dry.exceptions.map((e) => e.title)).toEqual(['Take-home pay for "Consulting" is missing']);
    const income = dry.totals.find((t) => t.slot === "personal" && t.group === "INCOME")!;
    expect(income.difference).toBe(0);
    expect(income.heldForReview).toBe(100000);

    const first = await migrateUser(a.userId, "apply");
    expect(first.status).toBe("ok");
    const second = await migrateUser(a.userId, "apply");
    expect(second.counts.IncomeSource).toMatchObject({ migrated: 0, unchanged: 2 });
    await migrateUser(b.userId, "apply");

    // No duplicates after two runs.
    const aBudgets = await listBudgets(a.userId);
    expect(aBudgets.map((x) => `${x.kind}:${x.status}`).sort()).toEqual(["BUSINESS:ACTIVE", "PERSONAL:ACTIVE"]);
    const personal = aBudgets.find((x) => x.kind === "PERSONAL")!;
    const business = aBudgets.find((x) => x.kind === "BUSINESS")!;
    expect(await prisma.budgetTransaction.count({ where: { budgetId: personal.id } })).toBe(2);
    expect(await prisma.budgetTransaction.count({ where: { budgetId: business.id } })).toBe(5);

    // No cross-client access.
    await expect(ownedBudget(b.userId, personal.id)).rejects.toMatchObject({ status: 404 });
    expect((await listBudgets(b.userId)).every((x) => !aBudgets.some((y) => y.id === x.id))).toBe(true);

    // Confirmed totals: the ambiguous income stays out until resolved.
    let data = await loadBudget(a.userId, personal.id);
    let s = summarizeMonth(data.lines, data.transactions, "2026-12", "2026-12-01");
    const paycheckDec = 300000 * 2; // Dec 2026: two biweekly paydays from the anchor
    expect(s.unsetLines).toHaveLength(1);
    expect(s.planned.income).toBe(paycheckDec);
    expect(s.planned.debtService).toBe(45000);

    // Resolve the ambiguous field without re-uploading anything.
    const [item] = await prisma.budgetReviewItem.findMany({ where: { budgetId: personal.id, status: "open" } });
    await resolveMigrationItem(a.userId, personal.id, item.id, "enter-take-home", 85000);
    data = await loadBudget(a.userId, personal.id);
    s = summarizeMonth(data.lines, data.transactions, "2026-12", "2026-12-01");
    expect(s.unsetLines).toHaveLength(0);
    expect(s.planned.income).toBe(paycheckDec + 85000);

    // A manual correction in Foundation after the backfill is picked up on the next run.
    await prisma.bill.updateMany({ where: { userId: a.userId, name: "Rent" }, data: { amount: 1850 } });
    await ensureMigrated(a.userId);
    const rent = await prisma.budgetLine.findFirst({ where: { budgetId: personal.id, name: "Rent" } });
    expect(Number(rent!.amount)).toBe(185000);
    // The resolved item stays resolved; the consulting line keeps the person's amount.
    const consulting = await prisma.budgetLine.findFirst({ where: { budgetId: personal.id, name: "Consulting" } });
    expect(Number(consulting!.amount)).toBe(85000);

    // The business budget keeps actual history and one-time items out of the suggestion evidence.
    const biz = await loadBudget(a.userId, business.id);
    const software = biz.lines.find((l) => l.name === "Software")!;
    expect(software.amount).toBeNull();
    expect(software.historicalAvg).toBe(4500);
    expect(biz.lines.find((l) => l.name === "Revenue")!.historicalAvg).toBe(1000000);
  });

  it("rolls back untouched rows, keeps a later manual edit, and retries cleanly", async () => {
    const a = await seedClient("r");
    await migrateUser(a.userId, "apply");
    const personal = (await listBudgets(a.userId)).find((x) => x.kind === "PERSONAL")!;
    const rent = (await loadBudget(a.userId, personal.id)).lines.find((l) => l.name === "Rent")!;
    await updateLine(a.userId, personal.id, rent.id, { amount: 190000 });

    const rb = await rollbackUser(a.userId);
    expect(rb.kept).toContain(`Bill:${(await prisma.bill.findFirst({ where: { userId: a.userId, name: "Rent" } }))!.id}`);
    const after = await prisma.budgetLine.findMany({ where: { budget: { userId: a.userId } } });
    expect(after.map((l) => l.name)).toEqual(["Rent"]);
    expect(Number(after[0].amount)).toBe(190000);
    // Foundation data was never touched.
    expect(await prisma.bill.count({ where: { userId: a.userId } })).toBe(2);
    expect(await prisma.debtPayment.count({ where: { userId: a.userId } })).toBe(2);

    const retry = await migrateUser(a.userId, "apply");
    expect(retry.status).toBe("ok");
    const lines = await prisma.budgetLine.findMany({ where: { budget: { userId: a.userId, kind: "PERSONAL" }, deletedAt: null } });
    expect(lines.filter((l) => l.name === "Rent")).toHaveLength(1);
    expect(Number(lines.find((l) => l.name === "Rent")!.amount)).toBe(190000);
    expect(await prisma.budgetTransaction.count({ where: { budget: { userId: a.userId, kind: "PERSONAL" } } })).toBe(2);
  });

  it("flags a bill that duplicates a loan payment and keeps it out of totals until decided", async () => {
    const user = await makeUser("dup");
    await prisma.debt.create({ data: { userId: user.id, lender: "Ally Auto", type: "AUTO", balance: 9000, balanceAsOf: new Date("2026-09-01"), monthlyPayment: 450 } });
    await prisma.bill.create({ data: { userId: user.id, name: "Ally car payment", category: "TRANSPORTATION", amount: 450 } });
    const r = await migrateUser(user.id, "apply");
    expect(r.exceptions[0].title).toContain("may duplicate");
    const [budget] = await listBudgets(user.id);
    const data = await loadBudget(user.id, budget.id);
    const s = summarizeMonth(data.lines, data.transactions, "2026-12", "2026-12-01");
    expect(s.planned.spending).toBe(45000); // counted once
  });
});
