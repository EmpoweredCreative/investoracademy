/**
 * Budget lines that pay a debt from the Debt section: a line shows that debt's figures
 * (the same analysis as the Debt page, with the synced balance and last payment), only
 * the owner's own debts can be linked, and Foresight is told each debt's lender, kind and
 * payment (never the balance) so it can link lines itself. AI client mocked (no network).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { makeUser, resetDb } from "@/test/db";
import { addMonthsYm, todayIn } from "../months";

const respond = { current: (() => null) as (content: string) => unknown };
const seen: string[] = [];
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      parse: async (req: { messages: { content: string }[] }) => {
        seen.push(req.messages[0].content);
        return { parsed_output: respond.current(req.messages[0].content), stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } };
      },
    };
  },
}));
vi.mock("@anthropic-ai/sdk/helpers/zod", () => ({ zodOutputFormat: () => ({ type: "json_schema" }) }));

const { foresightAnalyze, setActivityConsent } = await import("../foresight");
const { applyProposal } = await import("../proposals");
const { createBudget, createLine, loadBudget, updateLine } = await import("../service");

const thisMonth = todayIn("America/Chicago").slice(0, 7);

async function debt(userId: string, lender: string, type: "AUTO" | "HELOC" | "CREDIT_CARD", balance: number, payment: number, apr: number | null) {
  return prisma.debt.create({ data: { userId, lender, type, balance, balanceAsOf: new Date(`${thisMonth}-01T00:00:00Z`), monthlyPayment: payment, apr } });
}

describe("Budget lines that pay a debt", () => {
  beforeEach(async () => {
    await resetDb();
    process.env.ANTHROPIC_API_KEY = "test-key-not-used";
    seen.length = 0;
  });

  it("shows the Debt section's figures, synced balance and last payment, and only links the owner's debts", async () => {
    const user = await makeUser("a");
    const other = await makeUser("b");
    const b = await createBudget(user.id, { kind: "PERSONAL", name: "Home", startMonth: thisMonth, start: "blank" } as never);
    const car = await debt(user.id, "Summit Auto", "AUTO", 18000, 510, 6.9);
    await prisma.bankAccount.create({ data: { userId: user.id, debtId: car.id, institution: "Riverbend CU", name: "Auto loan", externalId: "acct-1", balance: -18000, balanceDate: new Date(), lastSeenAt: new Date() } });
    await prisma.debtPayment.create({ data: { userId: user.id, debtId: car.id, source: "simplefin", date: new Date(`${thisMonth}-05T00:00:00Z`), amount: 510, description: "LOAN PMT" } });
    const theirs = await debt(other.id, "Someone Else Bank", "CREDIT_CARD", 900, 50, 20);

    const { line } = await createLine(user.id, b.id, { group: "DEBT_SERVICE", category: "Auto loans", name: "Car loan", amount: 51000, debtId: car.id });
    const data = await loadBudget(user.id, b.id);
    expect(data.debts.map((d) => d.lender)).toEqual(["Summit Auto"]);
    const d = data.debts[0];
    expect(d).toMatchObject({ balance: 1800000, payment: 51000, apr: 6.9, syncedFrom: "Riverbend CU", lastPayment: { date: `${thisMonth}-05`, amount: 51000 } });
    expect(d.monthlyInterest).toBe(Math.round((18000 * 0.069 * 100) / 12));
    expect(d.payoffMonth).toMatch(/^\d{4}-\d{2}$/);
    expect(data.lines.find((l) => l.id === line.id)!.debtId).toBe(car.id);

    // Someone else's debt can't be linked, on create or update.
    await expect(createLine(user.id, b.id, { group: "DEBT_SERVICE", name: "X", amount: 1, debtId: theirs.id })).rejects.toThrow(/isn't one of yours/);
    await expect(updateLine(user.id, b.id, line.id, { debtId: theirs.id })).rejects.toThrow(/isn't one of yours/);
    await updateLine(user.id, b.id, line.id, { debtId: null });
    expect((await loadBudget(user.id, b.id)).lines.find((l) => l.id === line.id)!.debtId).toBeNull();
  });

  it("tells Foresight each debt's lender, kind and payment (no balance) and links the lines it recommends", async () => {
    const user = await makeUser("a");
    await setActivityConsent(user.id, true);
    const b = await createBudget(user.id, { kind: "PERSONAL", name: "Home", startMonth: thisMonth, start: "blank" } as never);
    const heloc = await debt(user.id, "Riverbend CU", "HELOC", 48000, 615, 8.1);
    await debt(user.id, "Northpeak Card", "CREDIT_CARD", 2200, 90, 0);
    for (const k of [3, 2, 1]) {
      const m = addMonthsYm(thisMonth, -k);
      await prisma.budgetTransaction.create({ data: { budgetId: b.id, source: "mercury", externalId: `h${k}`, date: new Date(`${m}-09T00:00:00Z`), amount: BigInt(-61500), description: "RIVERBEND LN PMT", counterparty: "Riverbend CU" } });
    }
    respond.current = (content) => {
      const debts = JSON.parse(content.split("<debts>\n")[1].split("\n</debts>")[0]) as { id: string; lender: string }[];
      const payee = JSON.parse(content.split("<activity>\n")[1].split("\n</activity>")[0])[0].id;
      const ref = debts.find((x) => x.lender === "Riverbend CU")!.id;
      return {
        explanation: "x",
        transfers: [],
        questions: [],
        items: [
          { action: "add", line_id: null, group: "EXPENSE", category: "Housing", name: "HELOC (Riverbend CU)", amount: "615", schedule: "MONTHLY", every_months: null, from_savings: false, due_day: 9, debt: ref, payees: [{ id: payee, percent: 100 }], reason: "x" },
          // An id it wasn't given is ignored.
          { action: "add", line_id: null, group: "DEBT_SERVICE", category: "Loans", name: "Mystery", amount: "10", schedule: "MONTHLY", every_months: null, from_savings: false, due_day: null, debt: "d99", payees: [], reason: "x" },
        ],
      };
    };
    const p = await foresightAnalyze(user.id, b.id);
    const sent = seen[0].split("<debts>\n")[1].split("\n</debts>")[0];
    expect(JSON.parse(sent)).toEqual([
      { id: "d1", lender: "Riverbend CU", kind: "HELOC", payment: "615.00" },
      { id: "d2", lender: "Northpeak Card", kind: "CREDIT_CARD", payment: "90.00" },
    ]);
    expect(sent).not.toContain("48000");
    expect(seen[0]).not.toContain(heloc.id);

    await applyProposal(user.id, b.id, p.id, p.changes.map((c) => c.id));
    const lines = (await loadBudget(user.id, b.id)).lines;
    expect(lines.find((l) => l.name === "HELOC (Riverbend CU)")!.debtId).toBe(heloc.id);
    expect(lines.find((l) => l.name === "Mystery")!.debtId).toBeNull();
  });
});
