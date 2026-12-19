/**
 * Foundation → Stewardship migration.
 *
 * Source (read only, never modified or deleted):
 *   IncomeSource, Bill, Debt (+ DebtPayment), BusinessMonth, BusinessExpense.
 * Kept in place and reused by Stewardship screens: Debt, DebtBalanceSnapshot, Asset,
 *   NetWorthSnapshot, BankAccount, FinanceChatMessage. (See docs/STEWARDSHIP_MIGRATION.md.)
 * Retained uploads: none. Foundation's statement reader never stored files.
 *
 * Every source row gets one StewardshipMigrationRecord keyed by (table, id). A run
 * first builds a plan of actions; a dry run reports it, an apply executes it. Re-runs
 * are idempotent; source edits made after the backfill are picked up; edits made in
 * Stewardship win when they're newer; rollback removes only untouched migrated rows.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { totalMonthlyPayment, type DebtInput } from "@/lib/foundation/calc";
import { monthlyEquivalent, type LineGroup, type Schedule } from "./plan";
import { dbDate, todayIn, ymOf, type Ym } from "./months";
import { snapshot } from "./service";

const CURRENCY = "USD"; // Foundation stored no currency; every amount was entered in dollars.

const BILL_LABEL: Record<string, string> = {
  HOUSING: "Housing",
  UTILITIES: "Utilities",
  INSURANCE: "Insurance",
  TRANSPORTATION: "Transportation",
  SUBSCRIPTIONS: "Subscriptions",
  GROCERIES: "Groceries",
  CHILDCARE: "Childcare",
  PHONE_INTERNET: "Phone & internet",
  OTHER: "Other",
};
const BIZ_LABEL: Record<string, string> = {
  PAYROLL: "Payroll",
  CONTRACTORS: "Contractors",
  SOFTWARE: "Software",
  INSURANCE: "Insurance",
  PROFESSIONAL: "Professional services",
  ADVERTISING: "Advertising",
  TRAVEL: "Travel",
  RENT: "Rent",
  OTHER: "Other",
};

const cents = (d: Prisma.Decimal | number | null | undefined) => (d == null ? null : Math.round(Number(d) * 100));
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 24);

type BudgetSlot = "personal" | "business";

interface LineAction {
  kind: "line";
  slot: BudgetSlot;
  sourceTable: string;
  sourceId: string;
  sourceHash: string;
  sourceUpdatedAt: Date;
  data: {
    group: LineGroup;
    name: string;
    category: string;
    amount: number | null;
    schedule: Schedule;
    dueDay: number | null;
    included: boolean;
    note: string | null;
    historicalAvg: number | null;
    debtId: string | null;
    sortOrder: number;
  };
  /** Ambiguity that needs a person. The line is kept outside totals until resolved. */
  review?: { title: string; original: unknown; proposed: unknown };
  /** Monthly amount in the Foundation summary, for reconciliation. */
  sourceMonthly: number;
}

interface TxnAction {
  kind: "txn";
  slot: BudgetSlot;
  sourceTable: string;
  sourceId: string;
  sourceHash: string;
  /** The source line this activity belongs to (resolved to a line id at apply time). */
  lineSource: { table: string; id: string };
  data: { date: string; amount: number; description: string; oneTime: boolean };
}

interface InPlace {
  kind: "in-place";
  sourceTable: string;
  sourceId: string;
  sourceHash: string;
  reason: string;
}

type Action = LineAction | TxnAction | InPlace;

export interface MigrationReport {
  userId: string;
  mode: "dry-run" | "apply" | "rollback";
  status: "ok" | "blocked" | "nothing-to-migrate";
  budgets: { slot: BudgetSlot; name: string; budgetId: string | null; startMonth: Ym; created: boolean }[];
  counts: Record<string, { source: number; migrated: number; unchanged: number; updated: number; review: number; keptInPlace: number; skipped: number }>;
  /** Per budget, per currency: source monthly totals vs confirmed destination + held for review. */
  totals: { slot: BudgetSlot; currency: string; group: LineGroup; source: number; confirmed: number; heldForReview: number; difference: number }[];
  /** Actuals per month (count and net amount), per budget. */
  periods: { slot: BudgetSlot; month: Ym; count: number; net: number }[];
  exceptions: { sourceTable: string; sourceId: string; title: string; reason: string }[];
  conflicts: { sourceTable: string; sourceId: string; resolution: string }[];
  blockers: string[];
  runId?: string;
}

async function readSource(userId: string) {
  const [user, incomes, bills, debts, payments, months, expenses, assets, snapshots] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, timezone: true, profileType: true } }),
    prisma.incomeSource.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.bill.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.debt.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.debtPayment.findMany({ where: { userId }, orderBy: { date: "asc" } }),
    prisma.businessMonth.findMany({ where: { userId }, orderBy: { month: "asc" } }),
    prisma.businessExpense.findMany({ where: { userId }, orderBy: { month: "asc" } }),
    prisma.asset.findMany({ where: { userId }, select: { id: true, updatedAt: true } }),
    prisma.netWorthSnapshot.findMany({ where: { userId }, select: { id: true } }),
  ]);
  return { user, incomes, bills, debts, payments, months, expenses, assets, snapshots };
}
type Source = Awaited<ReturnType<typeof readSource>>;

const debtInput = (d: Source["debts"][number]): DebtInput => ({
  id: d.id,
  lender: d.lender,
  type: d.type,
  balance: Number(d.balance),
  balanceAsOf: d.balanceAsOf.toISOString().slice(0, 10),
  monthlyPayment: Number(d.monthlyPayment),
  apr: d.apr == null ? null : Number(d.apr),
  aprIsEstimate: d.aprIsEstimate,
  creditLimit: d.creditLimit == null ? null : Number(d.creditLimit),
  escrowTaxes: d.escrowTaxes == null ? null : Number(d.escrowTaxes),
  escrowInsurance: d.escrowInsurance == null ? null : Number(d.escrowInsurance),
  pmi: d.pmi == null ? null : Number(d.pmi),
  paidOffAt: d.paidOffAt?.toISOString() ?? null,
});

const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));

/** Build the action list from source rows. Pure apart from its inputs. */
export function planActions(src: Source): { actions: Action[]; slots: Set<BudgetSlot> } {
  const actions: Action[] = [];
  const slots = new Set<BudgetSlot>();
  let order = 0;

  for (const inc of src.incomes) {
    slots.add("personal");
    const net = cents(inc.netAmount);
    const gross = cents(inc.amount)!;
    const freq = inc.frequency as Schedule;
    const missingNet = net == null;
    actions.push({
      kind: "line",
      slot: "personal",
      sourceTable: "IncomeSource",
      sourceId: inc.id,
      sourceHash: hash([inc.name, inc.type, inc.amount, inc.netAmount, inc.frequency, inc.active]),
      sourceUpdatedAt: inc.updatedAt,
      data: {
        group: "INCOME",
        name: inc.name,
        category: inc.type === "OWNER_DRAW" || inc.type === "DISTRIBUTION" ? "Owner pay" : "Income",
        // Take-home is the cash-flow amount. Missing take-home stays unset (not guessed) until reviewed.
        amount: missingNet ? null : net,
        schedule: freq,
        dueDay: null,
        included: inc.active,
        note: `Gross ${(gross / 100).toFixed(2)} per period (from Foundation).`,
        historicalAvg: null,
        debtId: null,
        sortOrder: order++,
      },
      review: missingNet
        ? {
            title: `Take-home pay for "${inc.name}" is missing`,
            original: { field: "netAmount", value: null, gross, frequency: freq },
            proposed: { options: ["use-gross", "enter-take-home", "exclude"], suggestedAmount: gross },
          }
        : undefined,
      sourceMonthly: inc.active ? (monthlyEquivalent({ amount: net ?? gross, schedule: freq }) ?? 0) : 0,
    });
  }

  const openDebts = src.debts.filter((d) => !d.paidOffAt);
  for (const b of src.bills) {
    slots.add("personal");
    const amount = cents(b.amount)!;
    // A bill that names a lender with an open loan may be the loan payment entered twice.
    const lender = openDebts.find((d) => {
      const bw = words(b.name);
      return [...words(d.lender)].some((w) => bw.has(w)) && Math.abs(Number(d.monthlyPayment) * 100 - amount) <= 100;
    });
    actions.push({
      kind: "line",
      slot: "personal",
      sourceTable: "Bill",
      sourceId: b.id,
      sourceHash: hash([b.name, b.category, b.amount, b.frequency, b.dueDay, b.autopay]),
      sourceUpdatedAt: b.updatedAt,
      data: {
        group: "EXPENSE",
        name: b.name,
        category: BILL_LABEL[b.category] ?? "Other",
        amount,
        schedule: b.frequency as Schedule,
        dueDay: b.dueDay,
        included: !lender,
        note: b.autopay ? "Autopay" : null,
        historicalAvg: null,
        debtId: null,
        sortOrder: order++,
      },
      review: lender
        ? {
            title: `"${b.name}" may duplicate the ${lender.lender} loan payment`,
            original: { bill: b.name, amount, debt: lender.lender, debtPayment: cents(lender.monthlyPayment) },
            proposed: { options: ["keep-both", "same-as-debt"], held: "Left out of totals until you decide." },
          }
        : undefined,
      sourceMonthly: monthlyEquivalent({ amount, schedule: b.frequency as Schedule }) ?? 0,
    });
  }

  for (const d of src.debts) {
    // The debt itself stays in place (balances, history, payoff tools). Open debts get a payment line.
    actions.push({
      kind: "in-place",
      sourceTable: "Debt",
      sourceId: d.id,
      sourceHash: hash([d.lender, d.balance, d.monthlyPayment, d.paidOffAt]),
      reason: "Kept in place; shown in Stewardship › Debt.",
    });
    if (d.paidOffAt) continue;
    slots.add("personal");
    const monthly = Math.round(totalMonthlyPayment(debtInput(d)) * 100);
    actions.push({
      kind: "line",
      slot: "personal",
      sourceTable: "Debt:payment",
      sourceId: d.id,
      sourceHash: hash([d.lender, d.monthlyPayment, d.escrowTaxes, d.escrowInsurance, d.pmi, d.paidOffAt]),
      sourceUpdatedAt: d.updatedAt,
      data: {
        group: "DEBT_SERVICE",
        name: `${d.lender} payment`,
        category: "Debt",
        amount: monthly,
        schedule: "MONTHLY",
        dueDay: null,
        included: true,
        note: monthly !== Math.round(Number(d.monthlyPayment) * 100) ? "Includes escrow and PMI." : null,
        historicalAvg: null,
        debtId: d.id,
        sortOrder: order++,
      },
      sourceMonthly: monthly,
    });
  }

  for (const p of src.payments) {
    actions.push({
      kind: "txn",
      slot: "personal",
      sourceTable: "DebtPayment",
      sourceId: p.id,
      sourceHash: hash([p.date, p.amount, p.description, p.debtId]),
      lineSource: { table: "Debt:payment", id: p.debtId },
      data: { date: p.date.toISOString().slice(0, 10), amount: -cents(p.amount)!, description: p.description, oneTime: false },
    });
  }

  // Business P&L: actual history only. Plans start unset, with the history shown as evidence.
  if (src.months.length || src.expenses.length) {
    slots.add("business");
    const allMonths = new Set([...src.months.map((m) => ymOf(m.month)), ...src.expenses.map((e) => ymOf(e.month))]);
    const n = Math.max(1, allMonths.size);
    const revenueTotal = src.months.reduce((s, m) => s + cents(m.revenue)!, 0);
    actions.push({
      kind: "line",
      slot: "business",
      sourceTable: "BusinessMonth:line",
      sourceId: src.user.id,
      sourceHash: hash(["revenue"]),
      sourceUpdatedAt: new Date(0),
      data: {
        group: "INCOME",
        name: "Revenue",
        category: "Revenue",
        amount: null,
        schedule: "MONTHLY",
        dueDay: null,
        included: true,
        note: "Monthly revenue from your Business P&L.",
        historicalAvg: Math.round(revenueTotal / n),
        debtId: null,
        sortOrder: 0,
      },
      sourceMonthly: 0,
    });
    for (const m of src.months) {
      actions.push({
        kind: "txn",
        slot: "business",
        sourceTable: "BusinessMonth",
        sourceId: m.id,
        sourceHash: hash([m.month, m.revenue]),
        lineSource: { table: "BusinessMonth:line", id: src.user.id },
        data: { date: m.month.toISOString().slice(0, 10), amount: cents(m.revenue)!, description: "Revenue (Business P&L month total)", oneTime: false },
      });
    }
    const categories = [...new Set(src.expenses.map((e) => e.category))];
    categories.forEach((cat, i) => {
      const recurring = src.expenses.filter((e) => e.category === cat && !e.oneTime).reduce((s, e) => s + cents(e.amount)!, 0);
      actions.push({
        kind: "line",
        slot: "business",
        sourceTable: "BusinessExpense:line",
        sourceId: `${src.user.id}:${cat}`,
        sourceHash: hash([cat]),
        sourceUpdatedAt: new Date(0),
        data: {
          group: "EXPENSE",
          name: BIZ_LABEL[cat] ?? cat,
          category: BIZ_LABEL[cat] ?? cat,
          amount: null,
          schedule: "MONTHLY",
          dueDay: null,
          included: true,
          note: null,
          historicalAvg: Math.round(recurring / n),
          debtId: null,
          sortOrder: i + 1,
        },
        sourceMonthly: 0,
      });
    });
    for (const e of src.expenses) {
      actions.push({
        kind: "txn",
        slot: "business",
        sourceTable: "BusinessExpense",
        sourceId: e.id,
        sourceHash: hash([e.month, e.name, e.category, e.amount, e.oneTime]),
        lineSource: { table: "BusinessExpense:line", id: `${src.user.id}:${e.category}` },
        data: { date: e.month.toISOString().slice(0, 10), amount: -cents(e.amount)!, description: e.name, oneTime: e.oneTime },
      });
    }
  }

  for (const a of src.assets) {
    actions.push({ kind: "in-place", sourceTable: "Asset", sourceId: a.id, sourceHash: hash([a.updatedAt]), reason: "Kept in place; shown in Stewardship › Net Worth." });
  }
  for (const s of src.snapshots) {
    actions.push({ kind: "in-place", sourceTable: "NetWorthSnapshot", sourceId: s.id, sourceHash: "-", reason: "Kept in place; net worth history." });
  }
  return { actions, slots };
}

function startMonthFor(src: Source, slot: BudgetSlot, today: string): Ym {
  const dates: string[] =
    slot === "personal"
      ? [
          ...src.incomes.map((i) => i.createdAt.toISOString()),
          ...src.bills.map((b) => b.createdAt.toISOString()),
          ...src.debts.filter((d) => !d.paidOffAt).map((d) => d.createdAt.toISOString()),
          ...src.payments.map((p) => p.date.toISOString()),
        ]
      : [...src.months.map((m) => m.month.toISOString()), ...src.expenses.map((e) => e.month.toISOString())];
  const min = dates.sort()[0];
  return (min ?? today).slice(0, 7);
}

const emptyCount = () => ({ source: 0, migrated: 0, unchanged: 0, updated: 0, review: 0, keptInPlace: 0, skipped: 0 });

/**
 * Run the migration for one user. Dry runs write nothing but the run record.
 * Applies are blocked (and write nothing) when the dry run finds a discrepancy.
 */
export async function migrateUser(
  userId: string,
  mode: "dry-run" | "apply",
  opts: { recordDryRun?: boolean } = {}
): Promise<MigrationReport> {
  const src = await readSource(userId);
  const today = todayIn(src.user.timezone);
  const { actions, slots } = planActions(src);
  const ledger = await prisma.stewardshipMigrationRecord.findMany({ where: { userId } });
  const ledgerBy = new Map(ledger.map((r) => [`${r.sourceTable}:${r.sourceId}`, r]));

  const report: MigrationReport = {
    userId,
    mode,
    status: "ok",
    budgets: [],
    counts: {},
    totals: [],
    periods: [],
    exceptions: [],
    conflicts: [],
    blockers: [],
  };
  if (!actions.some((a) => a.kind !== "in-place")) {
    report.status = "nothing-to-migrate";
    return report;
  }

  // Budgets: one personal and one business at most, identified through the ledger.
  const budgetIds: Partial<Record<BudgetSlot, string>> = {};
  for (const slot of slots) {
    const rec = ledgerBy.get(`Budget:${slot}:${userId}`);
    const existing = rec?.destId ? await prisma.budget.findUnique({ where: { id: rec.destId } }) : null;
    if (existing && existing.userId !== userId) report.blockers.push(`Budget ${existing.id} belongs to another user.`);
    report.budgets.push({
      slot,
      name: slot === "personal" ? "Household" : "Business",
      budgetId: existing?.id ?? null,
      startMonth: existing ? ymOf(existing.startMonth) : startMonthFor(src, slot, today),
      created: !existing,
    });
    if (existing) budgetIds[slot] = existing.id;
  }

  // Count, reconcile and detect conflicts before writing.
  const destLines = await prisma.budgetLine.findMany({
    where: { id: { in: ledger.filter((r) => r.destTable === "BudgetLine" && r.destId).map((r) => r.destId!) } },
  });
  const destLineBy = new Map(destLines.map((l) => [l.id, l]));
  const totals = new Map<string, { source: number; confirmed: number; held: number }>();
  const addTotal = (slot: BudgetSlot, group: LineGroup, k: "source" | "confirmed" | "held", v: number) => {
    const key = `${slot}|${group}`;
    const t = totals.get(key) ?? { source: 0, confirmed: 0, held: 0 };
    t[k] += v;
    totals.set(key, t);
  };
  const periods = new Map<string, { count: number; net: number }>();

  for (const a of actions) {
    const c = (report.counts[a.sourceTable] ??= emptyCount());
    c.source++;
    const rec = ledgerBy.get(`${a.sourceTable}:${a.sourceId}`);
    if (a.kind === "in-place") {
      c.keptInPlace++;
      continue;
    }
    if (a.kind === "line") {
      addTotal(a.slot, a.data.group, "source", a.sourceMonthly);
      const dest = rec?.destId ? destLineBy.get(rec.destId) : undefined;
      const destAmount = dest ? (dest.deletedAt || !dest.included ? null : dest.amount == null ? null : Number(dest.amount)) : null;
      if (a.review && !(dest && dest.userEdited)) {
        c.review++;
        report.exceptions.push({ sourceTable: a.sourceTable, sourceId: a.sourceId, title: a.review.title, reason: "Held for review" });
        addTotal(a.slot, a.data.group, "held", a.sourceMonthly);
      } else if (dest && dest.userEdited) {
        // Edited in Stewardship: the person's value is the confirmed one.
        addTotal(a.slot, a.data.group, "confirmed", a.sourceMonthly);
      } else {
        addTotal(a.slot, a.data.group, "confirmed", a.data.included ? a.sourceMonthly : 0);
        if (!a.data.included && !a.review) addTotal(a.slot, a.data.group, "held", 0);
      }
      if (!rec) c.migrated++;
      else if (rec.sourceHash === a.sourceHash) c.unchanged++;
      else {
        c.updated++;
        if (dest?.userEdited) {
          const keepDest = dest.updatedAt > a.sourceUpdatedAt;
          report.conflicts.push({
            sourceTable: a.sourceTable,
            sourceId: a.sourceId,
            resolution: keepDest ? "Kept the newer Stewardship edit" : "Applied the newer Foundation edit",
          });
        }
      }
      void destAmount;
    } else {
      const month = a.data.date.slice(0, 7);
      const key = `${a.slot}|${month}`;
      const p = periods.get(key) ?? { count: 0, net: 0 };
      p.count++;
      p.net += a.data.amount;
      periods.set(key, p);
      if (!rec) c.migrated++;
      else if (rec.sourceHash === a.sourceHash) c.unchanged++;
      else c.updated++;
    }
  }

  // Source rows that disappeared since the backfill.
  const present = new Set(actions.map((a) => `${a.sourceTable}:${a.sourceId}`));
  for (const r of ledger) {
    if (r.sourceTable.startsWith("Budget:") || r.disposition === "skipped") continue;
    if (!present.has(`${r.sourceTable}:${r.sourceId}`)) {
      (report.counts[r.sourceTable] ??= emptyCount()).skipped++;
      report.conflicts.push({ sourceTable: r.sourceTable, sourceId: r.sourceId, resolution: "Deleted in Foundation after the backfill; removed unless edited in Stewardship" });
    }
  }

  for (const [key, t] of totals) {
    const [slot, group] = key.split("|") as [BudgetSlot, LineGroup];
    const difference = t.source - t.confirmed - t.held;
    report.totals.push({ slot, currency: CURRENCY, group, source: t.source, confirmed: t.confirmed, heldForReview: t.held, difference });
    // Edited lines legitimately differ from Foundation; everything else must reconcile exactly.
    if (difference !== 0) report.blockers.push(`${slot} ${group}: ${difference / 100} unexplained`);
  }
  report.periods = [...periods.entries()]
    .map(([k, v]) => ({ slot: k.split("|")[0] as BudgetSlot, month: k.split("|")[1], ...v }))
    .sort((a, b) => (a.slot === b.slot ? (a.month < b.month ? -1 : 1) : a.slot < b.slot ? -1 : 1));

  if (report.blockers.length) report.status = "blocked";

  if (mode === "dry-run" || report.status === "blocked") {
    if (mode === "apply" || opts.recordDryRun !== false) {
      const run = await prisma.stewardshipMigrationRun.create({
        data: { userId, mode, status: report.status, report: report as unknown as Prisma.InputJsonValue, finishedAt: new Date() },
      });
      report.runId = run.id;
    }
    return report;
  }
  const run = await prisma.stewardshipMigrationRun.create({ data: { userId, mode, status: "running" } });
  report.runId = run.id;

  try {
    await applyActions(userId, src, actions, report, run.id, ledgerBy, today);
    await prisma.stewardshipMigrationRun.update({
      where: { id: run.id },
      data: { status: "ok", report: report as unknown as Prisma.InputJsonValue, finishedAt: new Date() },
    });
  } catch (e) {
    await prisma.stewardshipMigrationRun.update({
      where: { id: run.id },
      data: { status: "failed", report: { ...report, error: (e as Error).message } as unknown as Prisma.InputJsonValue, finishedAt: new Date() },
    });
    throw e;
  }
  return report;
}

async function applyActions(
  userId: string,
  src: Source,
  actions: Action[],
  report: MigrationReport,
  runId: string,
  ledgerBy: Map<string, Awaited<ReturnType<typeof prisma.stewardshipMigrationRecord.findMany>>[number]>,
  today: string
) {
  const record = (sourceTable: string, sourceId: string, sourceHash: string, fields: Partial<Prisma.StewardshipMigrationRecordUncheckedCreateInput>) =>
    prisma.stewardshipMigrationRecord.upsert({
      where: { sourceTable_sourceId: { sourceTable, sourceId } },
      create: { userId, sourceTable, sourceId, sourceHash, runId, disposition: "migrated", ...fields },
      update: { sourceHash, runId, ...fields },
    });

  // 1. Budgets.
  const budgetIds: Partial<Record<BudgetSlot, string>> = {};
  for (const b of report.budgets) {
    if (b.budgetId) {
      budgetIds[b.slot] = b.budgetId;
      continue;
    }
    const created = await prisma.budget.create({
      data: {
        userId,
        name: b.name,
        kind: b.slot === "personal" ? "PERSONAL" : "BUSINESS",
        status: "ACTIVE",
        currency: CURRENCY,
        startMonth: dbDate(`${b.startMonth}-01`),
        setupStep: "done",
        activatedAt: new Date(),
        origin: "foundation",
      },
    });
    budgetIds[b.slot] = created.id;
    b.budgetId = created.id;
    await record(`Budget:${b.slot}`, userId, "-", { budgetId: created.id, destTable: "Budget", destId: created.id });
  }

  // 2. Lines.
  const lineIdBySource = new Map<string, string>();
  for (const a of actions) {
    if (a.kind !== "line") continue;
    const budgetId = budgetIds[a.slot]!;
    const budget = report.budgets.find((b) => b.slot === a.slot)!;
    const key = `${a.sourceTable}:${a.sourceId}`;
    const rec = ledgerBy.get(key);
    const existing = rec?.destId ? await prisma.budgetLine.findUnique({ where: { id: rec.destId } }) : null;
    const data = {
      group: a.data.group,
      name: a.data.name,
      category: a.data.category,
      amount: a.data.amount == null ? null : BigInt(a.data.amount),
      schedule: a.data.schedule,
      dueDay: a.data.dueDay,
      included: a.data.included,
      note: a.data.note,
      historicalAvg: a.data.historicalAvg == null ? null : BigInt(a.data.historicalAvg),
      debtId: a.data.debtId,
      sortOrder: a.data.sortOrder,
      sourceRef: `foundation:${a.sourceTable}:${a.sourceId}`,
    };
    let lineId: string;
    if (!existing) {
      if (rec?.destId) {
        // Removed for good (rolled back or hard deleted): leave it gone, but keep the ledger honest.
        lineIdBySource.set(key, "");
        continue;
      }
      const created = await prisma.budgetLine.create({ data: { budgetId, effectiveFrom: dbDate(`${budget.startMonth}-01`), ...data } });
      lineId = created.id;
    } else {
      lineId = existing.id;
      if (existing.deletedAt) {
        // The person removed it in Stewardship: it stays removed.
      } else if (rec && rec.sourceHash !== a.sourceHash) {
        const keepDest = existing.userEdited && existing.updatedAt > a.sourceUpdatedAt;
        if (!keepDest) await prisma.budgetLine.update({ where: { id: existing.id }, data: { ...data, userEdited: false } });
      } else if (!existing.userEdited && a.data.historicalAvg != null) {
        await prisma.budgetLine.update({ where: { id: existing.id }, data: { historicalAvg: data.historicalAvg } });
      }
    }
    lineIdBySource.set(key, lineId);
    if (a.review) {
      await prisma.budgetReviewItem.upsert({
        where: { budgetId_sourceRef: { budgetId, sourceRef: data.sourceRef } },
        create: {
          budgetId,
          kind: "migration",
          sourceRef: data.sourceRef,
          title: a.review.title,
          original: a.review.original as Prisma.InputJsonValue,
          proposed: { ...(a.review.proposed as object), lineId } as Prisma.InputJsonValue,
        },
        update: {},
      });
    }
    await record(a.sourceTable, a.sourceId, a.sourceHash, {
      budgetId,
      destTable: "BudgetLine",
      destId: lineId,
      disposition: a.review ? "review" : "migrated",
      reason: a.review?.title ?? null,
    });
  }

  // 3. Actuals.
  for (const a of actions) {
    if (a.kind !== "txn") continue;
    const budgetId = budgetIds[a.slot]!;
    const lineId = lineIdBySource.get(`${a.lineSource.table}:${a.lineSource.id}`) || null;
    const externalId = `${a.sourceTable}:${a.sourceId}`;
    const row = await prisma.budgetTransaction.upsert({
      where: { budgetId_source_externalId: { budgetId, source: "foundation", externalId } },
      create: {
        budgetId,
        source: "foundation",
        externalId,
        date: dbDate(a.data.date),
        amount: BigInt(a.data.amount),
        description: a.data.description,
        oneTime: a.data.oneTime,
        lineId,
      },
      // Source facts follow Foundation; the person's classification and notes are layered and kept.
      update: { date: dbDate(a.data.date), amount: BigInt(a.data.amount), description: a.data.description },
    });
    await record(a.sourceTable, a.sourceId, a.sourceHash, { budgetId, destTable: "BudgetTransaction", destId: row.id });
  }

  // 4. Kept-in-place records are listed in the ledger for reconciliation.
  for (const a of actions) {
    if (a.kind !== "in-place") continue;
    await record(a.sourceTable, a.sourceId, a.sourceHash, { disposition: "kept-in-place", reason: a.reason });
  }

  // 5. Source rows deleted after the backfill.
  const present = new Set(actions.map((a) => `${a.sourceTable}:${a.sourceId}`));
  for (const [key, r] of ledgerBy) {
    if (r.sourceTable.startsWith("Budget:") || r.disposition === "skipped" || present.has(key) || !r.destId) continue;
    if (r.destTable === "BudgetLine") {
      const l = await prisma.budgetLine.findUnique({ where: { id: r.destId } });
      if (l && !l.userEdited) await prisma.budgetLine.update({ where: { id: l.id }, data: { deletedAt: new Date() } });
    } else if (r.destTable === "BudgetTransaction") {
      const t = await prisma.budgetTransaction.findUnique({ where: { id: r.destId } });
      if (t && !t.userEditedAt) await prisma.budgetTransaction.delete({ where: { id: t.id } });
    }
    await prisma.stewardshipMigrationRecord.update({ where: { id: r.id }, data: { disposition: "skipped", reason: "Source deleted after backfill", runId } });
  }

  for (const b of report.budgets) {
    if (b.created && b.budgetId) await snapshot(b.budgetId, "migrated");
  }
  void src;
  void today;
}

/**
 * Undo a user's migration without losing anything they did afterwards: migrated rows
 * nobody touched are removed; edited rows, manual entries, imports and the budgets
 * holding them stay. Foundation tables were never changed, so nothing needs restoring there.
 */
export async function rollbackUser(userId: string) {
  const ledger = await prisma.stewardshipMigrationRecord.findMany({ where: { userId } });
  const kept: string[] = [];
  let removed = 0;
  for (const r of ledger) {
    if (!r.destId) {
      await prisma.stewardshipMigrationRecord.delete({ where: { id: r.id } });
      continue;
    }
    if (r.destTable === "BudgetTransaction") {
      const t = await prisma.budgetTransaction.findUnique({ where: { id: r.destId } });
      if (t && (t.userEditedAt || t.note)) {
        kept.push(`${r.sourceTable}:${r.sourceId}`);
        continue;
      }
      if (t) await prisma.budgetTransaction.delete({ where: { id: t.id } });
      removed++;
      await prisma.stewardshipMigrationRecord.delete({ where: { id: r.id } });
    }
  }
  for (const r of ledger.filter((x) => x.destTable === "BudgetLine")) {
    const l = await prisma.budgetLine.findUnique({ where: { id: r.destId! } });
    if (l && (l.userEdited || (await prisma.budgetTransaction.count({ where: { lineId: l.id } })) > 0)) {
      kept.push(`${r.sourceTable}:${r.sourceId}`);
      continue;
    }
    if (l) {
      await prisma.budgetReviewItem.deleteMany({ where: { budgetId: l.budgetId, sourceRef: l.sourceRef ?? "-" } });
      await prisma.budgetLine.delete({ where: { id: l.id } });
    }
    removed++;
    await prisma.stewardshipMigrationRecord.delete({ where: { id: r.id } });
  }
  for (const r of ledger.filter((x) => x.destTable === "Budget")) {
    const b = await prisma.budget.findUnique({
      where: { id: r.destId! },
      include: { _count: { select: { lines: true, transactions: true, imports: true, proposals: true } } },
    });
    if (b && (b._count.lines || b._count.transactions || b._count.imports || b._count.proposals)) {
      kept.push(`Budget:${b.id}`);
      continue;
    }
    if (b) await prisma.budget.delete({ where: { id: b.id } });
    await prisma.stewardshipMigrationRecord.delete({ where: { id: r.id } });
  }
  const run = await prisma.stewardshipMigrationRun.create({
    data: { userId, mode: "rollback", status: "ok", report: { removed, kept } as Prisma.InputJsonValue, finishedAt: new Date() },
  });
  return { runId: run.id, removed, kept };
}

/**
 * Open Stewardship for a user: migrate Foundation data on first visit (or pick up edits
 * made since), unless the dry run finds something unexplained.
 */
export async function ensureMigrated(userId: string): Promise<MigrationReport | null> {
  const report = await migrateUser(userId, "dry-run", { recordDryRun: false });
  if (report.status !== "ok") return report.status === "blocked" ? report : null;
  const pending = Object.values(report.counts).some((c) => c.migrated || c.updated || c.skipped);
  if (!pending) return null;
  return migrateUser(userId, "apply");
}

/** Resolve a migration exception from Review & Customize. */
export async function resolveMigrationItem(userId: string, budgetId: string, itemId: string, choice: string, amount?: number) {
  const item = await prisma.budgetReviewItem.findFirst({ where: { id: itemId, budgetId, budget: { userId } } });
  if (!item) throw new Error("NOT_FOUND");
  const proposed = item.proposed as { lineId?: string; suggestedAmount?: number };
  const lineId = proposed.lineId;
  const line = lineId ? await prisma.budgetLine.findFirst({ where: { id: lineId, budgetId } }) : null;
  if (line) {
    if (choice === "use-gross" && proposed.suggestedAmount != null) {
      await prisma.budgetLine.update({ where: { id: line.id }, data: { amount: BigInt(proposed.suggestedAmount), included: true, userEdited: true } });
    } else if (choice === "enter-take-home") {
      if (amount == null || amount < 0) throw new Error("Enter the take-home amount.");
      await prisma.budgetLine.update({ where: { id: line.id }, data: { amount: BigInt(amount), included: true, userEdited: true } });
    } else if (choice === "exclude") {
      await prisma.budgetLine.update({ where: { id: line.id }, data: { included: false, userEdited: true } });
    } else if (choice === "keep-both") {
      await prisma.budgetLine.update({ where: { id: line.id }, data: { included: true, userEdited: true } });
    } else if (choice === "same-as-debt") {
      await prisma.budgetLine.update({ where: { id: line.id }, data: { deletedAt: new Date(), userEdited: true } });
    }
    await prisma.budget.update({ where: { id: budgetId }, data: { revision: { increment: 1 } } });
  }
  await prisma.budgetReviewItem.update({
    where: { id: item.id },
    data: { status: "resolved", resolvedAt: new Date(), resolution: { choice, amount: amount ?? null } },
  });
}
