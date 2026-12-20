/**
 * Budget persistence. Every exported function takes the signed-in user's id and
 * checks ownership itself, so no route, job or AI tool can reach another user's
 * budget by changing an id. Plan edits bump Budget.revision so stale tabs and stale
 * proposals are detected instead of silently overwriting newer work.
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { toDb, toMinor, type Minor } from "./money";
import { addMonthsYm, dbDate, fromDbDate, todayIn, ymOf, type Ym } from "./months";
import type { LineGroup, PlanLine, Schedule, Txn } from "./plan";
import { STARTERS, type BudgetKind } from "./defaults";

export class StewardshipError extends Error {
  constructor(message: string, public status = 400, public code?: string, public detail?: unknown) {
    super(message);
    this.name = "StewardshipError";
  }
}

const notFound = () => new StewardshipError("Budget not found", 404, "NOT_FOUND");

// ─── Access ──────────────────────────────────────────────────

/** The budget if this user owns it. A wrong owner and a missing id look the same. */
export async function ownedBudget(userId: string, budgetId: string) {
  const budget = await prisma.budget.findFirst({ where: { id: budgetId, userId } });
  if (!budget) throw notFound();
  return budget;
}

async function ownedLine(userId: string, budgetId: string, lineId: string) {
  const line = await prisma.budgetLine.findFirst({ where: { id: lineId, budgetId, budget: { userId } } });
  if (!line) throw new StewardshipError("Line not found", 404, "NOT_FOUND");
  return line;
}

/** Fail when the caller's view is older than the saved budget (another tab or a sync changed it). */
function checkRevision(current: number, expected: number | undefined) {
  if (expected != null && expected !== current) {
    throw new StewardshipError(
      "This budget changed in another tab or window. Reload to see the latest version before saving.",
      409,
      "CONFLICT",
      { revision: current }
    );
  }
}

const bump = (budgetId: string) =>
  prisma.budget.update({ where: { id: budgetId }, data: { revision: { increment: 1 } }, select: { revision: true } });

// ─── Serialization ───────────────────────────────────────────

type LineRow = Prisma.BudgetLineGetPayload<{ include: { overrides: true } }>;

export interface LineDTO extends PlanLine {
  category: string | null;
  sortOrder: number;
  target: Minor | null;
  expectedOn: string | null;
  note: string | null;
  locked: boolean;
  userEdited: boolean;
  seriesId: string | null;
  historicalAvg: Minor | null;
  suggested: Minor | null;
  suggestionReason: string | null;
  suggestionKey: string | null;
  debtId: string | null;
  sourceRef: string | null;
  updatedAt: string;
}

export function lineDTO(l: LineRow): LineDTO {
  return {
    id: l.id,
    group: l.group as LineGroup,
    name: l.name,
    category: l.category,
    sortOrder: l.sortOrder,
    amount: toMinor(l.amount),
    schedule: l.schedule as Schedule,
    intervalMonths: l.intervalMonths,
    dueDay: l.dueDay,
    effectiveFrom: ymOf(l.effectiveFrom),
    effectiveTo: l.effectiveTo ? ymOf(l.effectiveTo) : null,
    included: l.included,
    fromSavings: l.fromSavings,
    overrides: Object.fromEntries(l.overrides.map((o) => [ymOf(o.month), Number(o.amount)])),
    target: toMinor(l.target),
    expectedOn: fromDbDate(l.expectedOn),
    note: l.note,
    locked: l.locked,
    userEdited: l.userEdited,
    seriesId: l.seriesId,
    historicalAvg: toMinor(l.historicalAvg),
    suggested: toMinor(l.suggested),
    suggestionReason: l.suggestionReason,
    suggestionKey: l.suggestionKey,
    debtId: l.debtId,
    sourceRef: l.sourceRef,
    updatedAt: l.updatedAt.toISOString(),
  };
}

type TxnRow = Prisma.BudgetTransactionGetPayload<object>;

export interface TxnDTO extends Txn {
  description: string;
  counterparty: string | null;
  note: string | null;
  source: string;
  sourceAccount: string | null;
  splitParentId: string | null;
  oneTime: boolean;
  invoiceId: string | null;
  importBatchId: string | null;
}

export function txnDTO(t: TxnRow, splitParents: Set<string>): TxnDTO {
  return {
    id: t.id,
    date: fromDbDate(t.date)!,
    amount: Number(t.amount),
    lineId: t.lineId,
    excluded: t.excluded,
    isTransfer: t.isTransfer,
    pending: t.pending,
    isSplitParent: splitParents.has(t.id),
    description: t.description,
    counterparty: t.counterparty,
    note: t.note,
    source: t.source,
    sourceAccount: t.sourceAccount,
    splitParentId: t.splitParentId,
    oneTime: t.oneTime,
    invoiceId: t.invoiceId,
    importBatchId: t.importBatchId,
  };
}

export type BudgetRow = Awaited<ReturnType<typeof ownedBudget>>;

export function budgetDTO(b: BudgetRow) {
  return {
    id: b.id,
    name: b.name,
    kind: b.kind as BudgetKind,
    status: b.status as "DRAFT" | "ACTIVE" | "ARCHIVED",
    currency: b.currency,
    startMonth: ymOf(b.startMonth),
    estimatedIncome: toMinor(b.estimatedIncome),
    setupStep: b.setupStep,
    carryover: b.carryover,
    revision: b.revision,
    activatedAt: b.activatedAt?.toISOString() ?? null,
    origin: b.origin,
    cashBalance: toMinor(b.cashBalance),
    cashBalanceAsOf: fromDbDate(b.cashBalanceAsOf),
    updatedAt: b.updatedAt.toISOString(),
  };
}
export type BudgetDTO = ReturnType<typeof budgetDTO>;

// ─── Budgets ─────────────────────────────────────────────────

export async function listBudgets(userId: string) {
  const rows = await prisma.budget.findMany({
    where: { userId, status: { not: "ARCHIVED" } },
    orderBy: [{ status: "desc" }, { createdAt: "asc" }],
  });
  return rows.map(budgetDTO);
}

/** The last budget this user opened, if it still exists and is theirs. */
export async function lastBudgetId(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { lastBudgetId: true } });
  if (user?.lastBudgetId) {
    const ok = await prisma.budget.findFirst({
      where: { id: user.lastBudgetId, userId, status: { not: "ARCHIVED" } },
      select: { id: true },
    });
    if (ok) return ok.id;
  }
  const first = await prisma.budget.findFirst({
    where: { userId, status: { not: "ARCHIVED" } },
    orderBy: [{ status: "desc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  return first?.id ?? null;
}

export async function rememberBudget(userId: string, budgetId: string) {
  await ownedBudget(userId, budgetId);
  await prisma.user.update({ where: { id: userId }, data: { lastBudgetId: budgetId } });
}

export const createBudgetSchema = z.object({
  kind: z.enum(["PERSONAL", "BUSINESS"]),
  name: z.string().trim().min(1).max(80),
  startMonth: z.string().regex(/^\d{4}-\d{2}$/),
  estimatedIncome: z.number().int().nonnegative().nullable().optional(),
  start: z.enum(["guided", "blank"]).default("guided"),
  currency: z.string().length(3).optional(),
});

export async function createBudget(userId: string, input: z.input<typeof createBudgetSchema>) {
  const data = createBudgetSchema.parse(input);
  const count = await prisma.budget.count({ where: { userId, status: { not: "ARCHIVED" } } });
  if (count >= 50) throw new StewardshipError("You can keep up to 50 budgets. Archive one to add another.");
  const from = dbDate(`${data.startMonth}-01`);
  const budget = await prisma.budget.create({
    data: {
      userId,
      name: data.name,
      kind: data.kind,
      currency: data.currency ?? "USD",
      startMonth: from,
      estimatedIncome: toDb(data.estimatedIncome ?? null),
      setupStep: "sources",
      lines:
        data.start === "guided"
          ? {
              create: STARTERS[data.kind].map((s, i) => ({
                group: s.group,
                name: s.name,
                category: s.category,
                schedule: s.schedule ?? "MONTHLY",
                sortOrder: i,
                effectiveFrom: from,
                // The estimate becomes the first income line's plan; everything else starts unset.
                amount: i === 0 && data.estimatedIncome != null ? toDb(data.estimatedIncome) : null,
              })),
            }
          : undefined,
    },
  });
  await prisma.user.update({ where: { id: userId }, data: { lastBudgetId: budget.id } });
  await snapshot(budget.id, "created");
  return budgetDTO(budget);
}

export const budgetPatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  setupStep: z.enum(["type", "sources", "import", "review", "done"]).optional(),
  carryover: z.boolean().optional(),
  estimatedIncome: z.number().int().nonnegative().nullable().optional(),
  status: z.enum(["DRAFT", "ARCHIVED"]).optional(),
  cashBalance: z.number().int().min(-1e13).max(1e13).nullable().optional(),
  cashBalanceAsOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

export async function updateBudget(userId: string, budgetId: string, patch: z.input<typeof budgetPatchSchema>) {
  await ownedBudget(userId, budgetId);
  const p = budgetPatchSchema.parse(patch);
  const row = await prisma.budget.update({
    where: { id: budgetId },
    data: {
      ...(p.name !== undefined ? { name: p.name } : {}),
      ...(p.setupStep !== undefined ? { setupStep: p.setupStep } : {}),
      ...(p.carryover !== undefined ? { carryover: p.carryover } : {}),
      ...(p.estimatedIncome !== undefined ? { estimatedIncome: toDb(p.estimatedIncome) } : {}),
      ...(p.status !== undefined ? { status: p.status } : {}),
      ...(p.cashBalance !== undefined ? { cashBalance: toDb(p.cashBalance) } : {}),
      ...(p.cashBalanceAsOf !== undefined ? { cashBalanceAsOf: p.cashBalanceAsOf ? dbDate(p.cashBalanceAsOf) : null } : {}),
    },
  });
  return budgetDTO(row);
}

/** Everything a budget screen needs. */
export async function loadBudget(userId: string, budgetId: string, opts: { from?: Ym; to?: Ym } = {}) {
  const budget = await ownedBudget(userId, budgetId);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  const today = todayIn(user?.timezone ?? "America/New_York");
  const [lines, txns, reviewCount, invoices] = await Promise.all([
    prisma.budgetLine.findMany({
      where: { budgetId, deletedAt: null },
      include: { overrides: true },
      orderBy: [{ group: "asc" }, { sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    prisma.budgetTransaction.findMany({
      where: {
        budgetId,
        ...(opts.from || opts.to
          ? {
              date: {
                ...(opts.from ? { gte: dbDate(`${opts.from}-01`) } : {}),
                ...(opts.to ? { lt: dbDate(`${addMonthsYm(opts.to, 1)}-01`) } : {}),
              },
            }
          : {}),
      },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    }),
    prisma.budgetReviewItem.count({ where: { budgetId, status: "open" } }),
    prisma.budgetInvoice.findMany({ where: { budgetId }, orderBy: { dueOn: "asc" } }),
  ]);
  const banks = await prisma.budgetSourceAssignment.findMany({
    where: { budgetId, balance: { not: null } },
    select: { label: true, balance: true, balanceAt: true },
  });
  const parents = new Set(txns.filter((t) => t.splitParentId).map((t) => t.splitParentId!));
  return {
    budget: budgetDTO(budget),
    today,
    lines: lines.map(lineDTO),
    transactions: txns.map((t) => txnDTO(t, parents)),
    invoices: invoices.map((i) => ({
      id: i.id,
      source: i.source,
      number: i.number,
      customer: i.customer,
      issuedOn: fromDbDate(i.issuedOn),
      dueOn: fromDbDate(i.dueOn),
      total: Number(i.total),
      reportedPaid: Number(i.reportedPaid),
      status: i.status,
      lineId: i.lineId,
      supersedes: i.supersedes,
    })),
    openReviewItems: reviewCount,
    /** Bank balances from assigned accounts; the cash forecast starts here when present. */
    bankBalances: banks.map((x) => ({ label: x.label, balance: Number(x.balance), asOf: x.balanceAt?.toISOString() ?? null })),
    /** The owner's open debts from the Debt section, for lines that pay them (linked by debtId). */
    debts: await (await import("./debts")).listDebts(userId, today),
    /** SimpleFIN is connected (Settings), so debts can be pulled from the bank. */
    simplefinConnected: (await prisma.apiCredential.count({ where: { userId, provider: "simplefin" } })) > 0,
  };
}
export type LoadedBudget = Awaited<ReturnType<typeof loadBudget>>;

// ─── Versions ────────────────────────────────────────────────

async function linesForSnapshot(budgetId: string) {
  const lines = await prisma.budgetLine.findMany({ where: { budgetId, deletedAt: null }, include: { overrides: true } });
  return lines.map(lineDTO);
}

export async function snapshot(budgetId: string, reason: string) {
  const [lines, budget, last] = await Promise.all([
    linesForSnapshot(budgetId),
    prisma.budget.findUniqueOrThrow({ where: { id: budgetId }, select: { revision: true } }),
    prisma.budgetVersion.findFirst({ where: { budgetId }, orderBy: { number: "desc" }, select: { number: true } }),
  ]);
  return prisma.budgetVersion.create({
    data: {
      budgetId,
      number: (last?.number ?? 0) + 1,
      reason,
      revision: budget.revision,
      snapshot: lines as unknown as Prisma.InputJsonValue,
    },
  });
}

/** Keep an automatic restore point at most every 10 minutes of editing. */
async function checkpoint(budgetId: string) {
  const last = await prisma.budgetVersion.findFirst({ where: { budgetId }, orderBy: { number: "desc" }, select: { createdAt: true } });
  if (!last || Date.now() - last.createdAt.getTime() > 10 * 60_000) await snapshot(budgetId, "checkpoint");
}

export async function listVersions(userId: string, budgetId: string) {
  await ownedBudget(userId, budgetId);
  const rows = await prisma.budgetVersion.findMany({
    where: { budgetId },
    orderBy: { number: "desc" },
    take: 50,
    select: { id: true, number: true, reason: true, revision: true, createdAt: true },
  });
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

/**
 * Restore a version's plan. The current plan is saved first, so a restore can itself
 * be undone. Line ids are kept, so classified transactions stay attached.
 */
export async function restoreVersion(userId: string, budgetId: string, versionId: string, expectedRevision?: number) {
  const budget = await ownedBudget(userId, budgetId);
  checkRevision(budget.revision, expectedRevision);
  const version = await prisma.budgetVersion.findFirst({ where: { id: versionId, budgetId } });
  if (!version) throw new StewardshipError("Version not found", 404, "NOT_FOUND");
  await snapshot(budgetId, "before-restore");
  const lines = version.snapshot as unknown as LineDTO[];
  const keep = new Set(lines.map((l) => l.id));
  await prisma.$transaction(async (tx) => {
    await tx.budgetLine.updateMany({ where: { budgetId, deletedAt: null, id: { notIn: [...keep] } }, data: { deletedAt: new Date() } });
    for (const l of lines) {
      const data = lineFromDTO(l);
      await tx.budgetLine.upsert({
        where: { id: l.id },
        create: { id: l.id, budgetId, ...data },
        update: { ...data, deletedAt: null },
      });
      await tx.budgetLineOverride.deleteMany({ where: { lineId: l.id } });
      const overrides = Object.entries(l.overrides ?? {});
      if (overrides.length) {
        await tx.budgetLineOverride.createMany({
          data: overrides.map(([m, amount]) => ({ lineId: l.id, month: dbDate(`${m}-01`), amount: BigInt(amount) })),
        });
      }
    }
    await tx.budget.update({ where: { id: budgetId }, data: { revision: { increment: 1 } } });
  });
  await snapshot(budgetId, "restored");
  return loadBudget(userId, budgetId);
}

function lineFromDTO(l: LineDTO) {
  return {
    group: l.group,
    name: l.name,
    category: l.category,
    sortOrder: l.sortOrder,
    amount: toDb(l.amount),
    schedule: l.schedule,
    intervalMonths: l.intervalMonths ?? null,
    dueDay: l.dueDay ?? null,
    effectiveFrom: dbDate(`${l.effectiveFrom}-01`),
    effectiveTo: l.effectiveTo ? dbDate(`${l.effectiveTo}-01`) : null,
    target: toDb(l.target),
    expectedOn: l.expectedOn ? dbDate(l.expectedOn) : null,
    note: l.note,
    included: l.included,
    fromSavings: l.fromSavings ?? false,
    locked: l.locked,
    userEdited: l.userEdited,
    seriesId: l.seriesId,
    historicalAvg: toDb(l.historicalAvg),
    suggested: toDb(l.suggested),
    suggestionKey: l.suggestionKey,
    suggestionReason: l.suggestionReason,
    debtId: l.debtId,
    sourceRef: l.sourceRef,
  };
}

// ─── Lines ───────────────────────────────────────────────────

const ym = z.string().regex(/^\d{4}-\d{2}$/);

export const lineInputSchema = z.object({
  group: z.enum(["INCOME", "EXPENSE", "DEBT_SERVICE", "ALLOCATION"]),
  name: z.string().trim().min(1).max(80),
  category: z.string().trim().max(60).nullable().optional(),
  amount: z.number().int().min(-1e13).max(1e13).nullable().optional(),
  schedule: z.enum(["WEEKLY", "BIWEEKLY", "SEMIMONTHLY", "MONTHLY", "QUARTERLY", "ANNUAL", "ONE_TIME", "CUSTOM"]).optional(),
  intervalMonths: z.number().int().min(1).max(60).nullable().optional(),
  dueDay: z.number().int().min(1).max(31).nullable().optional(),
  effectiveFrom: ym.optional(),
  effectiveTo: ym.nullable().optional(),
  target: z.number().int().nonnegative().nullable().optional(),
  expectedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
  included: z.boolean().optional(),
  fromSavings: z.boolean().optional(),
  /** The debt (from the Debt section) this line pays. Must be one of the owner's debts. */
  debtId: z.string().max(40).nullable().optional(),
  locked: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export async function createLine(userId: string, budgetId: string, input: z.input<typeof lineInputSchema>, expectedRevision?: number) {
  const budget = await ownedBudget(userId, budgetId);
  checkRevision(budget.revision, expectedRevision);
  const p = lineInputSchema.parse(input);
  if (p.debtId) await (await import("./debts")).assertOwnDebt(userId, p.debtId);
  if (p.category) {
    // "utilities" joins an existing "Utilities" category instead of starting a second one.
    const same = await prisma.budgetLine.findFirst({ where: { budgetId, group: p.group, deletedAt: null, category: { equals: p.category, mode: "insensitive" } }, select: { category: true } });
    if (same?.category) p.category = same.category;
  }
  const placeholder = p.category ? await starterPlaceholder(budgetId, p.group, p.category) : null;
  if (placeholder) {
    // The first item added to a starter category ("Housing") takes over the empty
    // starter line, so the category doesn't keep a blank "Housing" row beside "Rent".
    const line = await prisma.budgetLine.update({
      where: { id: placeholder.id },
      data: {
        name: p.name,
        category: p.category,
        ...(p.amount !== undefined ? { amount: toDb(p.amount) } : {}),
        ...(p.schedule ? { schedule: p.schedule } : {}),
        ...(p.dueDay !== undefined ? { dueDay: p.dueDay } : {}),
        ...(p.effectiveFrom ? { effectiveFrom: dbDate(`${p.effectiveFrom}-01`) } : {}),
        ...(p.note !== undefined ? { note: p.note } : {}),
        userEdited: true,
      },
      include: { overrides: true },
    });
    const { revision } = await bump(budgetId);
    await checkpoint(budgetId);
    return { line: lineDTO(line), revision };
  }
  const count = await prisma.budgetLine.count({ where: { budgetId, deletedAt: null } });
  if (count >= 400) throw new StewardshipError("A budget can hold up to 400 lines.");
  const max = await prisma.budgetLine.aggregate({ where: { budgetId, group: p.group }, _max: { sortOrder: true } });
  const line = await prisma.budgetLine.create({
    data: {
      budgetId,
      group: p.group,
      name: p.name,
      category: p.category ?? null,
      amount: toDb(p.amount ?? null),
      schedule: p.schedule ?? "MONTHLY",
      intervalMonths: p.intervalMonths ?? null,
      dueDay: p.dueDay ?? null,
      effectiveFrom: dbDate(`${p.effectiveFrom ?? ymOf(budget.startMonth)}-01`),
      effectiveTo: p.effectiveTo ? dbDate(`${p.effectiveTo}-01`) : null,
      target: toDb(p.target ?? null),
      expectedOn: p.expectedOn ? dbDate(p.expectedOn) : null,
      note: p.note ?? null,
      included: p.included ?? true,
      fromSavings: p.fromSavings ?? false,
      debtId: p.debtId ?? null,
      locked: p.locked ?? false,
      userEdited: true,
      sortOrder: p.sortOrder ?? (max._max.sortOrder ?? -1) + 1,
    },
    include: { overrides: true },
  });
  const { revision } = await bump(budgetId);
  await checkpoint(budgetId);
  return { line: lineDTO(line), revision };
}

/**
 * A starter line that's still exactly as the template made it: the only line in its
 * category, named after the category, no amount, never edited, and nothing filed to it.
 */
async function starterPlaceholder(budgetId: string, group: string, category: string) {
  const inCategory = await prisma.budgetLine.findMany({
    where: { budgetId, group: group as never, deletedAt: null, category: { equals: category, mode: "insensitive" } },
    select: { id: true, name: true, amount: true, userEdited: true, locked: true, sourceRef: true, _count: { select: { transactions: true, overrides: true } } },
  });
  if (inCategory.length !== 1) return null;
  const l = inCategory[0];
  const untouched = l.name.toLowerCase() === category.toLowerCase() && l.amount == null && !l.userEdited && !l.locked && !l.sourceRef && l._count.transactions === 0 && l._count.overrides === 0;
  return untouched ? l : null;
}

/** Rename a category: every line in that group filed under it moves to the new name. */
export async function renameCategory(userId: string, budgetId: string, group: string, from: string, to: string, expectedRevision?: number) {
  const budget = await ownedBudget(userId, budgetId);
  checkRevision(budget.revision, expectedRevision);
  const g = z.enum(["INCOME", "EXPENSE", "DEBT_SERVICE", "ALLOCATION"]).parse(group);
  const name = z.string().trim().min(1).max(60).parse(to);
  const old = z.string().max(60).parse(from);
  const res = await prisma.budgetLine.updateMany({
    where: { budgetId, group: g, deletedAt: null, ...(old ? { category: { equals: old, mode: "insensitive" as const } } : { category: null }) },
    data: { category: name },
  });
  if (res.count === 0) throw new StewardshipError("That category isn't in this budget.", 404, "NOT_FOUND");
  const { revision } = await bump(budgetId);
  await checkpoint(budgetId);
  return { renamed: res.count, revision };
}

/**
 * How an amount change applies once a budget is active:
 *  - "all": the line as a whole (drafts, or fixing a typo everywhere)
 *  - "month": this month only (an override)
 *  - "months": selected months only (overrides)
 *  - "forward": this and future months (the line splits at that month; prior months keep their amount)
 */
export const editScopeSchema = z.object({
  scope: z.enum(["all", "month", "months", "forward"]).default("all"),
  month: ym.optional(),
  months: z.array(ym).max(120).optional(),
});

export const linePatchSchema = lineInputSchema.partial().extend({ restoreSuggestion: z.boolean().optional() });

export async function updateLine(
  userId: string,
  budgetId: string,
  lineId: string,
  patch: z.input<typeof linePatchSchema>,
  scopeInput: z.input<typeof editScopeSchema> = {},
  expectedRevision?: number
) {
  const budget = await ownedBudget(userId, budgetId);
  checkRevision(budget.revision, expectedRevision);
  const line = await ownedLine(userId, budgetId, lineId);
  if (line.deletedAt) throw new StewardshipError("This line was removed.", 409);
  const p = linePatchSchema.parse(patch);
  const { scope, month, months } = editScopeSchema.parse(scopeInput);

  if (p.restoreSuggestion) {
    if (line.suggested == null) throw new StewardshipError("There's no suggestion to restore on this line.");
    p.amount = Number(line.suggested);
  }

  const amountChanging = p.amount !== undefined && toDb(p.amount ?? null) !== line.amount;
  let resultId = lineId;

  if (amountChanging && scope === "month") {
    if (!month) throw new StewardshipError("Pick the month this change applies to.");
    await setOverride(lineId, month, p.amount ?? 0);
    delete p.amount;
  } else if (amountChanging && scope === "months") {
    if (!months?.length) throw new StewardshipError("Pick at least one month.");
    for (const m of months) await setOverride(lineId, m, p.amount ?? 0);
    delete p.amount;
  } else if (amountChanging && scope === "forward") {
    if (!month) throw new StewardshipError("Pick the first month this change applies to.");
    const from = ymOf(line.effectiveFrom);
    if (month > from) {
      // Split: the existing line ends the month before; a new line in the same series starts here.
      const seriesId = line.seriesId ?? line.id;
      const next = await prisma.$transaction(async (tx) => {
        await tx.budgetLine.update({
          where: { id: lineId },
          data: { effectiveTo: dbDate(`${addMonthsYm(month, -1)}-01`), seriesId },
        });
        const created = await tx.budgetLine.create({
          data: {
            ...lineFromDTO(lineDTO({ ...line, overrides: [] })),
            budgetId,
            seriesId,
            effectiveFrom: dbDate(`${month}-01`),
            amount: toDb(p.amount ?? null),
            userEdited: true,
            sourceRef: line.sourceRef,
          },
        });
        // Later month overrides move with the new line.
        await tx.budgetLineOverride.updateMany({
          where: { lineId, month: { gte: dbDate(`${month}-01`) } },
          data: { lineId: created.id },
        });
        return created;
      });
      resultId = next.id;
      delete p.amount;
    }
  }

  const data: Prisma.BudgetLineUpdateInput = { userEdited: true };
  if (p.group !== undefined) data.group = p.group;
  if (p.name !== undefined) data.name = p.name;
  if (p.category !== undefined) data.category = p.category;
  if (p.amount !== undefined) data.amount = toDb(p.amount);
  if (p.schedule !== undefined) data.schedule = p.schedule;
  if (p.intervalMonths !== undefined) data.intervalMonths = p.intervalMonths;
  if (p.dueDay !== undefined) data.dueDay = p.dueDay;
  if (p.effectiveFrom !== undefined) data.effectiveFrom = dbDate(`${p.effectiveFrom}-01`);
  if (p.effectiveTo !== undefined) data.effectiveTo = p.effectiveTo ? dbDate(`${p.effectiveTo}-01`) : null;
  if (p.target !== undefined) data.target = toDb(p.target);
  if (p.expectedOn !== undefined) data.expectedOn = p.expectedOn ? dbDate(p.expectedOn) : null;
  if (p.note !== undefined) data.note = p.note;
  if (p.included !== undefined) data.included = p.included;
  if (p.fromSavings !== undefined) data.fromSavings = p.fromSavings;
  if (p.debtId !== undefined) {
    if (p.debtId) await (await import("./debts")).assertOwnDebt(userId, p.debtId);
    data.debtId = p.debtId;
  }
  if (p.locked !== undefined) data.locked = p.locked;
  if (p.sortOrder !== undefined) data.sortOrder = p.sortOrder;
  // Locking/unlocking or reordering isn't an edit of the plan's values.
  const onlyMeta = Object.keys(p).every((k) => k === "locked" || k === "sortOrder");
  if (onlyMeta) delete data.userEdited;
  if (p.effectiveFrom && p.effectiveTo && p.effectiveTo < p.effectiveFrom) {
    throw new StewardshipError("The end month can't be before the start month.");
  }

  // Non-amount fields apply to the line that was edited (and, for a split, the new line too).
  const ids = resultId === lineId ? [lineId] : [lineId, resultId];
  for (const id of ids) await prisma.budgetLine.update({ where: { id }, data });
  const { revision } = await bump(budgetId);
  await checkpoint(budgetId);
  const rows = await prisma.budgetLine.findMany({ where: { id: { in: ids } }, include: { overrides: true } });
  return { lines: rows.map(lineDTO), revision };
}

async function setOverride(lineId: string, month: Ym, amount: Minor) {
  await prisma.budgetLineOverride.upsert({
    where: { lineId_month: { lineId, month: dbDate(`${month}-01`) } },
    create: { lineId, month: dbDate(`${month}-01`), amount: BigInt(amount) },
    update: { amount: BigInt(amount) },
  });
}

export async function clearOverride(userId: string, budgetId: string, lineId: string, month: Ym, expectedRevision?: number) {
  const budget = await ownedBudget(userId, budgetId);
  checkRevision(budget.revision, expectedRevision);
  await ownedLine(userId, budgetId, lineId);
  await prisma.budgetLineOverride.deleteMany({ where: { lineId, month: dbDate(`${month}-01`) } });
  return bump(budgetId);
}

/**
 * Remove a line. Drafts: removed (soft, so a removed suggestion stays removed after a
 * regeneration). Active budgets with a month: ends the line the month before, keeping history.
 */
export async function deleteLine(userId: string, budgetId: string, lineId: string, opts: { fromMonth?: Ym } = {}, expectedRevision?: number) {
  const budget = await ownedBudget(userId, budgetId);
  checkRevision(budget.revision, expectedRevision);
  const line = await ownedLine(userId, budgetId, lineId);
  const from = ymOf(line.effectiveFrom);
  if (budget.status === "ACTIVE" && opts.fromMonth && opts.fromMonth > from) {
    await prisma.budgetLine.update({
      where: { id: lineId },
      data: { effectiveTo: dbDate(`${addMonthsYm(opts.fromMonth, -1)}-01`), userEdited: true },
    });
  } else {
    await prisma.budgetLine.update({ where: { id: lineId }, data: { deletedAt: new Date(), userEdited: true } });
  }
  const { revision } = await bump(budgetId);
  await checkpoint(budgetId);
  return { revision };
}

/** Undo a delete (the client keeps an undo stack of these). */
export async function undeleteLine(userId: string, budgetId: string, lineId: string) {
  await ownedBudget(userId, budgetId);
  const line = await prisma.budgetLine.findFirst({ where: { id: lineId, budgetId } });
  if (!line) throw new StewardshipError("Line not found", 404, "NOT_FOUND");
  await prisma.budgetLine.update({ where: { id: lineId }, data: { deletedAt: null } });
  return bump(budgetId);
}

/** Merge `sourceId` into `targetId`: plans add up (as monthly equivalents when schedules differ), transactions follow. */
export async function mergeLines(userId: string, budgetId: string, sourceId: string, targetId: string, expectedRevision?: number) {
  const budget = await ownedBudget(userId, budgetId);
  checkRevision(budget.revision, expectedRevision);
  if (sourceId === targetId) throw new StewardshipError("Pick a different line to merge into.");
  const [a, b] = await Promise.all([ownedLine(userId, budgetId, sourceId), ownedLine(userId, budgetId, targetId)]);
  await snapshot(budgetId, "before-merge");
  const { monthlyEquivalent } = await import("./plan");
  let amount: bigint | null;
  let schedule = b.schedule;
  if (a.amount == null && b.amount == null) amount = null;
  else if (a.schedule === b.schedule) amount = (a.amount ?? BigInt(0)) + (b.amount ?? BigInt(0));
  else {
    const ma = monthlyEquivalent({ amount: toMinor(a.amount), schedule: a.schedule as Schedule, intervalMonths: a.intervalMonths }) ?? 0;
    const mb = monthlyEquivalent({ amount: toMinor(b.amount), schedule: b.schedule as Schedule, intervalMonths: b.intervalMonths }) ?? 0;
    amount = BigInt(ma + mb);
    schedule = "MONTHLY";
  }
  await prisma.$transaction([
    prisma.budgetTransaction.updateMany({ where: { budgetId, lineId: sourceId }, data: { lineId: targetId } }),
    prisma.budgetLine.update({
      where: { id: targetId },
      data: {
        amount,
        schedule,
        userEdited: true,
        note: [b.note, `Merged with "${a.name}".`].filter(Boolean).join(" "),
      },
    }),
    prisma.budgetLine.update({ where: { id: sourceId }, data: { deletedAt: new Date(), userEdited: true } }),
  ]);
  const { revision } = await bump(budgetId);
  return { revision };
}

// ─── Activation ──────────────────────────────────────────────

/**
 * Activate exactly what the user sees: the caller passes the revision it rendered and
 * activation fails if anything changed since. Nothing is regenerated.
 */
export async function activateBudget(userId: string, budgetId: string, expectedRevision: number) {
  const budget = await ownedBudget(userId, budgetId);
  checkRevision(budget.revision, expectedRevision);
  const lines = await prisma.budgetLine.count({ where: { budgetId, deletedAt: null } });
  if (lines === 0) throw new StewardshipError("Add at least one line before activating.");
  const row = await prisma.budget.update({
    where: { id: budgetId },
    data: { status: "ACTIVE", setupStep: "done", activatedAt: budget.activatedAt ?? new Date() },
  });
  await snapshot(budgetId, "activated");
  await prisma.user.update({ where: { id: userId }, data: { lastBudgetId: budgetId } });
  return budgetDTO(row);
}

// ─── Transactions ────────────────────────────────────────────

export const txnInputSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.number().int().refine((n) => n !== 0, "Enter an amount"),
  description: z.string().trim().min(1).max(200),
  counterparty: z.string().trim().max(120).nullable().optional(),
  lineId: z.string().nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
  isTransfer: z.boolean().optional(),
  oneTime: z.boolean().optional(),
});

async function assertLineInBudget(budgetId: string, lineId: string | null | undefined) {
  if (!lineId) return;
  const ok = await prisma.budgetLine.findFirst({ where: { id: lineId, budgetId }, select: { id: true } });
  if (!ok) throw new StewardshipError("That category isn't in this budget.", 400);
}

export async function createTransaction(userId: string, budgetId: string, input: z.input<typeof txnInputSchema>) {
  await ownedBudget(userId, budgetId);
  const p = txnInputSchema.parse(input);
  await assertLineInBudget(budgetId, p.lineId);
  const row = await prisma.budgetTransaction.create({
    data: {
      budgetId,
      date: dbDate(p.date),
      amount: BigInt(p.amount),
      description: p.description,
      counterparty: p.counterparty ?? null,
      lineId: p.lineId ?? null,
      note: p.note ?? null,
      isTransfer: p.isTransfer ?? false,
      oneTime: p.oneTime ?? false,
      source: "manual",
      userEditedAt: new Date(),
    },
  });
  return txnDTO(row, new Set());
}

/**
 * Layered edits on a transaction. Imported/bank records keep their date, amount and
 * description; only manual entries can change those.
 */
export const txnPatchSchema = txnInputSchema.partial().extend({ excluded: z.boolean().optional() });

export async function updateTransaction(userId: string, budgetId: string, txnId: string, patch: z.input<typeof txnPatchSchema>) {
  await ownedBudget(userId, budgetId);
  const t = await prisma.budgetTransaction.findFirst({ where: { id: txnId, budgetId } });
  if (!t) throw new StewardshipError("Transaction not found", 404, "NOT_FOUND");
  const p = txnPatchSchema.parse(patch);
  await assertLineInBudget(budgetId, p.lineId);
  const manual = t.source === "manual";
  if (!manual && (p.date !== undefined || p.amount !== undefined || p.description !== undefined || p.counterparty !== undefined)) {
    throw new StewardshipError("Bank and imported records can't be rewritten. Add a note, reclassify, split or exclude it instead.");
  }
  const row = await prisma.budgetTransaction.update({
    where: { id: txnId },
    data: {
      ...(p.date !== undefined ? { date: dbDate(p.date) } : {}),
      ...(p.amount !== undefined ? { amount: BigInt(p.amount) } : {}),
      ...(p.description !== undefined ? { description: p.description } : {}),
      ...(p.counterparty !== undefined ? { counterparty: p.counterparty } : {}),
      ...(p.lineId !== undefined ? { lineId: p.lineId } : {}),
      ...(p.note !== undefined ? { note: p.note } : {}),
      ...(p.isTransfer !== undefined ? { isTransfer: p.isTransfer } : {}),
      ...(p.oneTime !== undefined ? { oneTime: p.oneTime } : {}),
      ...(p.excluded !== undefined ? { excluded: p.excluded } : {}),
      userEditedAt: new Date(),
    },
  });
  return txnDTO(row, new Set());
}

export async function deleteTransaction(userId: string, budgetId: string, txnId: string) {
  await ownedBudget(userId, budgetId);
  const t = await prisma.budgetTransaction.findFirst({ where: { id: txnId, budgetId } });
  if (!t) throw new StewardshipError("Transaction not found", 404, "NOT_FOUND");
  if (t.source !== "manual" && !t.splitParentId) {
    throw new StewardshipError("Only transactions you entered can be deleted. Exclude this one instead.");
  }
  await prisma.budgetTransaction.delete({ where: { id: txnId } });
  return { ok: true };
}

export const splitSchema = z.object({
  parts: z
    .array(z.object({ amount: z.number().int(), lineId: z.string().nullable(), note: z.string().max(500).nullable().optional() }))
    .min(2)
    .max(20),
});

/** Split one record into parts that must add up to it exactly. The original stays intact. */
export async function splitTransaction(userId: string, budgetId: string, txnId: string, input: z.input<typeof splitSchema>) {
  await ownedBudget(userId, budgetId);
  const t = await prisma.budgetTransaction.findFirst({ where: { id: txnId, budgetId } });
  if (!t) throw new StewardshipError("Transaction not found", 404, "NOT_FOUND");
  if (t.splitParentId) throw new StewardshipError("Split the original transaction, not one of its parts.");
  const { parts } = splitSchema.parse(input);
  const total = parts.reduce((s, x) => s + x.amount, 0);
  if (BigInt(total) !== t.amount) {
    throw new StewardshipError(`The parts add up to ${total / 100}, but the transaction is ${Number(t.amount) / 100}.`);
  }
  for (const part of parts) await assertLineInBudget(budgetId, part.lineId);
  await prisma.$transaction([
    prisma.budgetTransaction.deleteMany({ where: { splitParentId: txnId } }),
    ...parts.map((part, i) =>
      prisma.budgetTransaction.create({
        data: {
          budgetId,
          date: t.date,
          amount: BigInt(part.amount),
          description: `${t.description} (part ${i + 1})`,
          counterparty: t.counterparty,
          lineId: part.lineId,
          note: part.note ?? null,
          splitParentId: txnId,
          source: "split",
          externalId: `${txnId}:${i}`,
          userEditedAt: new Date(),
        },
      })
    ),
  ]);
  return { ok: true };
}

export async function unsplitTransaction(userId: string, budgetId: string, txnId: string) {
  await ownedBudget(userId, budgetId);
  await prisma.budgetTransaction.deleteMany({ where: { budgetId, splitParentId: txnId } });
  return { ok: true };
}

// ─── Review items ────────────────────────────────────────────

export async function listReviewItems(userId: string, budgetId: string, status: "open" | "all" = "open") {
  await ownedBudget(userId, budgetId);
  const rows = await prisma.budgetReviewItem.findMany({
    where: { budgetId, ...(status === "open" ? { status: "open" } : {}) },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), resolvedAt: r.resolvedAt?.toISOString() ?? null }));
}

// ─── Notes ───────────────────────────────────────────────────

export async function listNotes(userId: string, budgetId: string) {
  await ownedBudget(userId, budgetId);
  return prisma.budgetNote.findMany({ where: { budgetId }, orderBy: { createdAt: "desc" } });
}

export async function addNote(userId: string, budgetId: string, body: string, month?: Ym) {
  await ownedBudget(userId, budgetId);
  const text = z.string().trim().min(1).max(4000).parse(body);
  return prisma.budgetNote.create({ data: { budgetId, body: text, month: month ? dbDate(`${month}-01`) : null } });
}

export async function deleteNote(userId: string, budgetId: string, noteId: string) {
  await ownedBudget(userId, budgetId);
  await prisma.budgetNote.deleteMany({ where: { id: noteId, budgetId } });
}

// ─── Review items ────────────────────────────────────────────

/** Settle a review item. Migration items apply the chosen option; import and match items are marked handled. */
export async function resolveReviewItem(userId: string, budgetId: string, itemId: string, choice: string, amount?: number) {
  await ownedBudget(userId, budgetId);
  const item = await prisma.budgetReviewItem.findFirst({ where: { id: itemId, budgetId } });
  if (!item) throw new StewardshipError("Review item not found", 404, "NOT_FOUND");
  if (item.status !== "open") return { ok: true };
  if (item.kind === "migration" && choice !== "dismiss") {
    const { resolveMigrationItem } = await import("./migrate");
    await resolveMigrationItem(userId, budgetId, itemId, choice, amount);
    return { ok: true };
  }
  await prisma.budgetReviewItem.update({
    where: { id: item.id },
    data: { status: choice === "dismiss" ? "dismissed" : "resolved", resolvedAt: new Date(), resolution: { choice } },
  });
  return { ok: true };
}
