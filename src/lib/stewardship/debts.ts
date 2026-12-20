/**
 * Debts from the Debt section (entered by hand or kept current by SimpleFIN), for the
 * budget lines that pay them. Uses the same analysis as the Debt page, so a line shows
 * the same balance, rate, interest and payoff date. Only the budget owner's own debts
 * are read or linked.
 */
import { prisma } from "@/lib/db";
import { analyzeDebt } from "@/lib/foundation/calc";
import { debtBankSync, serializeDebt } from "@/lib/foundation/store";
import type { Minor } from "./money";
import { StewardshipError } from "./service";

const cents = (dollars: number | null | undefined): Minor | null => (dollars == null ? null : Math.round(dollars * 100));

export interface DebtDTO {
  id: string;
  lender: string;
  type: string;
  balance: Minor;
  balanceAsOf: string;
  balanceEstimated: boolean;
  /** Where the balance comes from when it's synced, e.g. the bank's name. */
  syncedFrom: string | null;
  apr: number | null;
  aprIsEstimate: boolean;
  /** Monthly payment, with escrow for a mortgage. */
  payment: Minor;
  monthlyInterest: Minor | null;
  yearlyInterest: Minor | null;
  /** YYYY-MM */
  payoffMonth: string | null;
  remainingInterest: Minor | null;
  notPayingDown: boolean;
  lastPayment: { date: string; amount: Minor } | null;
}

/** The person's open debts with the Debt page's figures, in minor units. */
export async function listDebts(userId: string, today: string): Promise<DebtDTO[]> {
  const [rows, bank] = await Promise.all([
    prisma.debt.findMany({ where: { userId, paidOffAt: null }, orderBy: { createdAt: "asc" } }),
    debtBankSync(userId),
  ]);
  return rows.map((r) => {
    const d = serializeDebt(r);
    const a = analyzeDebt(d, today);
    const b = bank.get(r.id);
    return {
      id: r.id,
      lender: r.lender,
      type: r.type,
      balance: cents(a.balance)!,
      balanceAsOf: d.balanceAsOf,
      balanceEstimated: a.balanceEstimated,
      syncedFrom: b ? (b.institution ?? "your bank") : null,
      apr: a.apr,
      aprIsEstimate: a.aprIsEstimate,
      payment: cents(a.payment)!,
      monthlyInterest: cents(a.monthlyInterest),
      yearlyInterest: cents(a.yearlyInterest),
      payoffMonth: a.payoffDate ? a.payoffDate.slice(0, 7) : null,
      remainingInterest: cents(a.remainingInterest),
      notPayingDown: a.notPayingDown,
      lastPayment: b?.lastPayment ? { date: b.lastPayment.date, amount: cents(b.lastPayment.amount)! } : null,
    };
  });
}

/** A debt id is only accepted if it's one of this person's debts. */
export async function assertOwnDebt(userId: string, debtId: string) {
  const ok = await prisma.debt.findFirst({ where: { id: debtId, userId }, select: { id: true } });
  if (!ok) throw new StewardshipError("That debt isn't one of yours.", 404, "NOT_FOUND");
}
