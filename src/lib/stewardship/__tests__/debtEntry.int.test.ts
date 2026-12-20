/**
 * Debts entered or pulled from a budget line, so the budget can stand in for the Debt
 * page: a debt typed on a line is saved like the Debt page saves it and linked; pulling
 * from SimpleFIN (bank call replaced by a stub, no network) creates a debt for each loan
 * or card account and links the budget's debt lines by lender name or initials and type.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { makeUser, resetDb } from "@/test/db";
import { todayIn } from "../months";

vi.mock("@/lib/simplefin/sync", async (orig) => ({
  ...(await orig<typeof import("@/lib/simplefin/sync")>()),
  simplefinStatus: async (userId: string) => ((await prisma.apiCredential.count({ where: { userId } })) ? { connected: true } : { connected: false }),
  syncSimplefin: async () => ({ accounts: 0, linked: 0, newlyLinked: 0, balancesUpdated: 0, paymentsAdded: 0, warnings: [] }),
}));

const { pullDebts, saveDebtForLine } = await import("../debts");
const { createBudget, createLine, loadBudget } = await import("../service");
const thisMonth = todayIn("America/Chicago").slice(0, 7);
const today = todayIn("America/Chicago");

describe("Debts from the budget", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("enters a debt on a line, links it, edits it, and shows its interest and payoff", async () => {
    const user = await makeUser("a");
    const other = await makeUser("b");
    const b = await createBudget(user.id, { kind: "PERSONAL", name: "Home", startMonth: thisMonth, start: "blank" } as never);
    const { line } = await createLine(user.id, b.id, { group: "EXPENSE", category: "Housing", name: "HELOC (Riverbend CU)", amount: 61500 });

    await saveDebtForLine(user.id, b.id, line.id, { lender: "Riverbend CU", type: "HELOC", balance: 48000, balanceAsOf: today, monthlyPayment: 615, apr: 8.1 });
    let data = await loadBudget(user.id, b.id);
    const d = data.debts[0];
    expect(data.lines.find((l) => l.id === line.id)!.debtId).toBe(d.id);
    expect(d).toMatchObject({ lender: "Riverbend CU", type: "HELOC", balance: 4800000, payment: 61500, apr: 8.1 });
    expect(d.monthlyInterest).toBe(Math.round((48000 * 0.081 * 100) / 12));
    expect(d.payoffMonth).toMatch(/^\d{4}-\d{2}$/);
    expect(await prisma.debtBalanceSnapshot.count({ where: { debtId: d.id } })).toBe(1);

    await saveDebtForLine(user.id, b.id, line.id, { apr: 7.5 });
    data = await loadBudget(user.id, b.id);
    expect(data.debts).toHaveLength(1);
    expect(data.debts[0].apr).toBe(7.5);

    // Someone else can't touch this budget's lines.
    await expect(saveDebtForLine(other.id, b.id, line.id, { apr: 1 })).rejects.toThrow();
  });

  it("pulls loans and cards from SimpleFIN and links the budget's debt lines", async () => {
    const user = await makeUser("a");
    const b = await createBudget(user.id, { kind: "PERSONAL", name: "Home", startMonth: thisMonth, start: "blank" } as never);
    await expect(pullDebts(user.id, b.id)).rejects.toThrow(/Connect it in Settings/);

    await prisma.apiCredential.create({ data: { userId: user.id, provider: "simplefin", secret: "x", hint: "x" } as never });
    const acct = (institution: string, name: string, balance: number) =>
      prisma.bankAccount.create({ data: { userId: user.id, externalId: `${institution}-${name}`, institution, name, balance, balanceDate: new Date(), lastSeenAt: new Date() } });
    await acct("Summit Bank", "Auto Loan", -18000);
    await acct("New Harbor Federal Credit Union", "Loan 0001", -9000);
    await acct("Summit Bank", "Checking", 2500);
    const truck = (await createLine(user.id, b.id, { group: "DEBT_SERVICE", category: "Auto loans", name: "Truck Loan (NHFCU)", amount: 30000 })).line;
    const car = (await createLine(user.id, b.id, { group: "DEBT_SERVICE", category: "Auto loans", name: "Summit auto loan", amount: 51000 })).line;
    const rent = (await createLine(user.id, b.id, { group: "EXPENSE", category: "Housing", name: "Rent", amount: 150000 })).line;

    const r = await pullDebts(user.id, b.id);
    expect(r).toEqual({ accounts: 3, created: 2, linked: 2 });
    const data = await loadBudget(user.id, b.id);
    const byLine = (id: string) => data.debts.find((d) => d.id === data.lines.find((l) => l.id === id)!.debtId);
    expect(byLine(truck.id)).toMatchObject({ lender: "New Harbor Federal Credit Union", balance: 900000, payment: 30000, syncedFrom: "New Harbor Federal Credit Union" });
    expect(byLine(car.id)).toMatchObject({ lender: "Summit Bank", type: "AUTO", balance: 1800000, payment: 51000 });
    expect(data.lines.find((l) => l.id === rent.id)!.debtId).toBeNull();

    // Pulling again changes nothing.
    expect(await pullDebts(user.id, b.id)).toEqual({ accounts: 3, created: 0, linked: 0 });
  });
});
