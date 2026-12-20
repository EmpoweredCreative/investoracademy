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
  /** The payment as entered (principal and interest for a mortgage), for editing. */
  monthlyPayment: Minor;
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
      monthlyPayment: cents(d.monthlyPayment)!,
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

/** Words that describe a loan rather than name a lender; they don't count as a name match. */
const GENERIC = new Set(["loan", "loans", "auto", "car", "truck", "van", "vehicle", "card", "cards", "mortgage", "heloc", "home", "equity", "line", "payment", "pmt", "personal", "student", "checking", "savings", "account"]);

/** "New Harbor Federal Credit Union" → "nhfcu": lenders often appear by their initials. */
const initials = (s: string) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((w) => w[0]).join("");

/** A budget line that pays a loan or card, by its name or group. */
export const looksLikeDebt = (line: { group: string; name: string; category?: string | null }) =>
  line.group === "DEBT_SERVICE" || /\b(mortgage|heloc|home equity|loan|card)\b/i.test(`${line.name} ${line.category ?? ""}`);

/**
 * Pull debts in from SimpleFIN and attach them to this budget's lines:
 *  1. refresh SimpleFIN (balances and payments);
 *  2. every loan or card account without a debt gets one: lender from the bank,
 *     balance from the account, type from the account name (rate isn't provided);
 *  3. each debt line in the budget without a debt is linked to the one debt it clearly
 *     matches by lender name or initials and loan type, with the payment amount as a
 *     tie-break. Anything unclear is left for the person to pick.
 */
export async function pullDebts(userId: string, budgetId: string) {
  const { ownedBudget } = await import("./service");
  await ownedBudget(userId, budgetId);
  const sf = await import("@/lib/simplefin/sync");
  const { isLiability, typeFromName, words } = await import("@/lib/simplefin/match");
  const status = await sf.simplefinStatus(userId);
  if (!status.connected) throw new StewardshipError("SimpleFIN isn't connected. Connect it in Settings, then pull again.", 400, "NO_SIMPLEFIN");
  try {
    await sf.syncSimplefin(userId);
  } catch (e) {
    throw new StewardshipError(`SimpleFIN couldn't be reached: ${e instanceof Error ? e.message : "try again later"}.`, 502, "SIMPLEFIN");
  }

  // 2. A debt for each loan or card account that doesn't have one.
  const accounts = await prisma.bankAccount.findMany({ where: { userId, provider: "simplefin", ignored: false } });
  let created = 0;
  for (const a of accounts) {
    if (a.debtId || !isLiability({ id: a.id, institution: a.institution, name: a.name, balance: a.balance.toNumber() })) continue;
    const type = (typeFromName(`${a.name} ${a.institution ?? ""}`) ?? "OTHER") as "OTHER";
    const debt = await prisma.debt.create({
      data: { userId, lender: (a.institution || a.name).slice(0, 120), type, balance: Math.abs(a.balance.toNumber()), balanceAsOf: a.balanceDate, monthlyPayment: 0, apr: null },
    });
    await sf.linkAccount(userId, a.id, debt.id);
    created++;
  }

  // 3. Link this budget's debt lines to their debts.
  const [lines, debts, linkedAccounts, lastPayments] = await Promise.all([
    prisma.budgetLine.findMany({ where: { budgetId, deletedAt: null } }),
    prisma.debt.findMany({ where: { userId, paidOffAt: null } }),
    prisma.bankAccount.findMany({ where: { userId, debtId: { not: null } }, select: { debtId: true, name: true, institution: true } }),
    prisma.debtPayment.findMany({ where: { userId }, orderBy: { date: "desc" }, distinct: ["debtId"], select: { debtId: true, amount: true } }),
  ]);
  const taken = new Set(lines.map((l) => l.debtId).filter(Boolean));
  const acct = new Map(linkedAccounts.map((a) => [a.debtId!, a]));
  const paid = new Map(lastPayments.map((p) => [p.debtId, Math.round(p.amount.toNumber() * 100)]));
  let linked = 0;
  for (const line of lines) {
    if (line.debtId || line.locked || !looksLikeDebt(line)) continue;
    const have = new Set(words(line.name));
    const lineType = typeFromName(line.name);
    const amount = line.amount == null ? null : Number(line.amount);
    const scored = debts
      .filter((d) => !taken.has(d.id))
      .map((d) => {
        const a = acct.get(d.id);
        const names = [d.lender, a?.institution ?? "", a?.name ?? ""];
        let score = 0;
        if (names.some((n) => words(n).some((w) => w.length > 2 && !GENERIC.has(w) && have.has(w)) || (initials(n).length > 2 && have.has(initials(n))))) score += 3;
        if (lineType && lineType === d.type) score += 2;
        const pay = paid.get(d.id) ?? Math.round(d.monthlyPayment.toNumber() * 100);
        if (amount && pay && Math.abs(pay - amount) / amount < 0.1) score += 1;
        return { d, score };
      })
      .filter((x) => x.score >= 3)
      .sort((x, y) => y.score - x.score);
    if (!scored.length || (scored[1] && scored[1].score === scored[0].score)) continue;
    const d = scored[0].d;
    await prisma.budgetLine.update({ where: { id: line.id }, data: { debtId: d.id } });
    // A debt pulled from the bank has no payment yet: the budget's amount is the best guess.
    if (d.monthlyPayment.toNumber() === 0 && amount) await prisma.debt.update({ where: { id: d.id }, data: { monthlyPayment: amount / 100 } });
    taken.add(d.id);
    linked++;
  }
  return { accounts: accounts.length, created, linked };
}

/**
 * Enter or edit the debt a budget line pays, right from the line: lender, type,
 * balance, rate and payment, validated and saved the same way as the Debt page
 * (a typed balance is kept as a manual reading). A new debt is linked to the line.
 */
export async function saveDebtForLine(userId: string, budgetId: string, lineId: string, input: Record<string, unknown>) {
  const { ownedBudget, updateLine } = await import("./service");
  await ownedBudget(userId, budgetId);
  const line = await prisma.budgetLine.findFirst({ where: { id: lineId, budgetId, deletedAt: null } });
  if (!line) throw new StewardshipError("That line isn't in this budget.", 404, "NOT_FOUND");
  const { debtSchema, toData } = await import("@/lib/foundation/store");
  const { recordManualReading } = await import("@/lib/foundation/debtReadings");
  if (line.debtId) {
    await assertOwnDebt(userId, line.debtId);
    const p = debtSchema.partial().parse(input);
    delete p.paidOffAt;
    const row = await prisma.debt.update({ where: { id: line.debtId }, data: toData(p) as never });
    if (p.balance !== undefined || p.balanceAsOf !== undefined) await recordManualReading(row);
    return { debtId: line.debtId };
  }
  if ((await prisma.debt.count({ where: { userId } })) >= 60) throw new StewardshipError("You can add up to 60 debts.", 400);
  const p = debtSchema.parse(input);
  const row = await prisma.debt.create({ data: { userId, ...(toData({ ...p, paidOffAt: undefined }) as object) } as never });
  await recordManualReading(row);
  await updateLine(userId, budgetId, line.id, { debtId: row.id });
  return { debtId: row.id };
}
