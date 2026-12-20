/**
 * Proposals: Foresight (AI) and history-based suggestions both produce a list of
 * changes. Nothing is applied on submission. Each change is evaluated here,
 * deterministically, against the budget as it stands, and the user accepts any subset.
 * Locked lines, removed suggestions and lines edited since the proposal are protected.
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { scale, type Minor } from "./money";
import { addMonthsYm, dbDate, ymOf, type Ym } from "./months";
import { monthlyEquivalent, type LineGroup, type Schedule } from "./plan";
import { lineDTO, ownedBudget, snapshot, StewardshipError, type LineDTO } from "./service";

const ymStr = z.string().regex(/^\d{4}-\d{2}$/);
const schedule = z.enum(["WEEKLY", "BIWEEKLY", "SEMIMONTHLY", "MONTHLY", "QUARTERLY", "ANNUAL", "ONE_TIME", "CUSTOM"]);
/** Payee keys (computed on the server, never taken from the model) whose transactions this change files. */
const matchKeys = z.array(z.string().max(80)).max(40).optional();
/** Shown with a change so the person can see which payees it came from. */
const payeeLabels = z.array(z.string().max(60)).max(40).optional();
/** Part of each payment from a payee (a card used for groceries and gas): key and label from the server, percent from the model. */
const shares = z.array(z.object({ key: z.string().max(80), label: z.string().max(60), percent: z.number().min(1).max(100) })).max(20).optional();

/** What a proposal may ask for. Validated before anything is stored or shown. */
export const changeSpecSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add_line"),
    group: z.enum(["INCOME", "EXPENSE", "DEBT_SERVICE", "ALLOCATION"]),
    name: z.string().trim().min(1).max(80),
    category: z.string().trim().min(1).max(60).optional(),
    amount: z.number().int(),
    schedule: schedule.default("MONTHLY"),
    /** CUSTOM schedules: every N months (6 = twice a year, 24 = every two years). */
    intervalMonths: z.number().int().min(1).max(60).optional(),
    /** Paid from savings or another fund: kept out of monthly totals. */
    fromSavings: z.boolean().optional(),
    /** The debt this line pays (checked against the owner's debts when applied). */
    debtId: z.string().max(40).optional(),
    dueDay: z.number().int().min(1).max(31).optional(),
    startMonth: ymStr,
    assumption: z.string().max(400).optional(),
    matchKeys,
    payees: payeeLabels,
    shares,
  }),
  z.object({
    op: z.literal("set_amount"),
    lineId: z.string(),
    amount: z.number().int(),
    startMonth: ymStr,
    category: z.string().trim().min(1).max(60).optional(),
    /** New name, e.g. a starter "Housing" line that's really the mortgage. */
    rename: z.string().trim().min(1).max(80).optional(),
    fromSavings: z.boolean().optional(),
    debtId: z.string().max(40).optional(),
    assumption: z.string().max(400).optional(),
    matchKeys,
    payees: payeeLabels,
    shares,
  }),
  z.object({
    op: z.literal("adjust_percent"),
    lineId: z.string(),
    percent: z.number().min(-100).max(1000),
    startMonth: ymStr,
    assumption: z.string().max(400).optional(),
  }),
  z.object({
    op: z.literal("mark_one_time"),
    lineId: z.string(),
    assumption: z.string().max(400).optional(),
  }),
  z.object({
    op: z.literal("end_line"),
    lineId: z.string(),
    startMonth: ymStr,
    assumption: z.string().max(400).optional(),
  }),
  z.object({
    op: z.literal("mark_transfer"),
    matchKeys: z.array(z.string().max(80)).min(1).max(40),
    payees: payeeLabels,
    assumption: z.string().max(400).optional(),
  }),
]);
export type ChangeSpec = z.infer<typeof changeSpecSchema>;

export interface EvaluatedChange {
  id: string;
  spec: ChangeSpec;
  label: string;
  lineName: string;
  /** The category a new or changed line sits under, for grouping the review list. */
  category?: string | null;
  before: Minor | null;
  after: Minor | null;
  beforeSchedule?: Schedule;
  afterSchedule?: Schedule;
  startMonth: Ym | null;
  /** Change in monthly cash (+ more money in or less out, − the reverse). */
  monthlyCashImpact: Minor;
  assumption: string | null;
  warnings: string[];
  /** Why this change can't be applied (locked line, missing line). */
  blocked: string | null;
  status?: "accepted" | "rejected";
}

export const MAX_CHANGES = 80;

/** Something Foresight couldn't tell from the activity, asked of the person. Payee keys are never sent to the AI provider. */
export interface ProposalQuestion {
  id: string;
  question: string;
  options: string[];
  payees: { key: string; label: string }[];
}

const sign = (group: LineGroup) => (group === "INCOME" ? 1 : -1);

/** Evaluate specs against the current lines: before/after, monthly impact, warnings. */
export function evaluateChanges(specs: ChangeSpec[], lines: LineDTO[]): EvaluatedChange[] {
  return specs.map((spec, i) => {
    const id = `c${i + 1}`;
    const assumption = spec.assumption ?? null;
    if (spec.op === "mark_transfer") {
      const who = spec.payees?.length ? spec.payees.join(", ") : "these payees";
      return {
        id,
        spec,
        label: `Treat ${who} as transfers, not spending or income`,
        lineName: who,
        category: null,
        before: null,
        after: null,
        startMonth: null,
        monthlyCashImpact: 0,
        assumption,
        warnings: [],
        blocked: null,
      };
    }
    if (spec.op === "add_line") {
      // Paid from savings: no effect on the monthly budget.
      const monthly = spec.fromSavings ? 0 : (monthlyEquivalent({ amount: spec.amount, schedule: spec.schedule, intervalMonths: spec.intervalMonths ?? null }) ?? 0);
      const warnings: string[] = [];
      if (spec.group === "EXPENSE" && /\b(hire|salary|employee|developer|engineer|staff|payroll)\b/i.test(spec.name)) {
        warnings.push("Salary only. Employer payroll taxes, benefits and equipment usually add 15–30% and aren't included.");
      }
      return {
        id,
        spec,
        label: `${spec.category && spec.category.toLowerCase() !== spec.name.toLowerCase() ? `Add "${spec.name}" under ${spec.category}` : `Add "${spec.name}"`}${howOften(spec.schedule, spec.intervalMonths)}${spec.fromSavings ? ", paid from savings" : ""}`,
        lineName: spec.name,
        category: spec.category ?? null,
        before: null,
        after: spec.amount,
        afterSchedule: spec.schedule,
        startMonth: spec.startMonth,
        monthlyCashImpact: sign(spec.group) * monthly,
        assumption,
        warnings,
        blocked: null,
      };
    }
    const line = lines.find((l) => l.id === spec.lineId);
    if (!line) {
      return {
        id,
        spec,
        label: "Change a line that no longer exists",
        lineName: "Unknown line",
        before: null,
        after: null,
        startMonth: "startMonth" in spec ? spec.startMonth : null,
        monthlyCashImpact: 0,
        assumption,
        warnings: [],
        blocked: "That line was removed after this proposal was made.",
      };
    }
    const blocked = line.locked ? "This line is locked. Unlock it to let Foresight change it." : null;
    const beforeMonthly = monthlyEquivalent(line) ?? 0;
    const base = { id, spec, lineName: line.name, category: ("category" in spec && spec.category) || line.category, assumption, blocked, beforeSchedule: line.schedule };
    switch (spec.op) {
      case "set_amount": {
        const after = spec.amount;
        const savings = spec.fromSavings ?? line.fromSavings ?? false;
        const afterMonthly = savings ? 0 : (monthlyEquivalent({ ...line, amount: after }) ?? 0);
        const was = line.fromSavings ? 0 : beforeMonthly;
        return {
          ...base,
          label: `${spec.rename && spec.rename !== line.name ? `Rename "${line.name}" to "${spec.rename}" and set its amount` : `Set "${line.name}" to a new amount`}${spec.fromSavings && !line.fromSavings ? ", paid from savings" : ""}`,
          before: line.amount,
          after,
          afterSchedule: line.schedule,
          startMonth: spec.startMonth,
          monthlyCashImpact: sign(line.group) * (afterMonthly - was),
          warnings: line.amount == null ? ["This line had no amount yet."] : [],
        };
      }
      case "adjust_percent": {
        const before = line.amount ?? 0;
        const after = before + scale(before, spec.percent, 100);
        const afterMonthly = monthlyEquivalent({ ...line, amount: after }) ?? 0;
        return {
          ...base,
          label: `${spec.percent >= 0 ? "Raise" : "Lower"} "${line.name}" ${Math.abs(spec.percent)}%`,
          before: line.amount,
          after,
          afterSchedule: line.schedule,
          startMonth: spec.startMonth,
          monthlyCashImpact: sign(line.group) * (afterMonthly - beforeMonthly),
          warnings: line.amount == null ? ["This line has no amount, so a percentage change has nothing to apply to."] : [],
        };
      }
      case "mark_one_time":
        return {
          ...base,
          label: `Treat "${line.name}" as a one-time item`,
          before: line.amount,
          after: line.amount,
          afterSchedule: "ONE_TIME" as Schedule,
          startMonth: line.effectiveFrom,
          monthlyCashImpact: sign(line.group) * (0 - beforeMonthly),
          warnings: [],
        };
      case "end_line":
        return {
          ...base,
          label: spec.startMonth <= line.effectiveFrom ? `Remove "${line.name}"` : `Stop "${line.name}"`,
          before: line.amount,
          after: null,
          startMonth: spec.startMonth,
          monthlyCashImpact: sign(line.group) * (0 - beforeMonthly),
          warnings: [],
        };
    }
  });
}

async function currentLines(budgetId: string) {
  const rows = await prisma.budgetLine.findMany({ where: { budgetId, deletedAt: null }, include: { overrides: true } });
  return rows.map(lineDTO);
}

export async function createProposal(
  userId: string,
  budgetId: string,
  input: { source: "history" | "foresight" | "activity"; prompt?: string; explanation?: string; specs: unknown[]; questions?: ProposalQuestion[] }
) {
  const budget = await ownedBudget(userId, budgetId);
  const specs = z.array(changeSpecSchema).max(MAX_CHANGES).parse(input.specs);
  const lines = await currentLines(budgetId);
  const changes = evaluateChanges(specs, lines);
  const row = await prisma.budgetProposal.create({
    data: {
      budgetId,
      source: input.source,
      prompt: input.prompt ?? null,
      explanation: input.explanation ?? null,
      baseRevision: budget.revision,
      changes: changes as unknown as Prisma.InputJsonValue,
      ...(input.questions?.length ? { questions: input.questions as unknown as Prisma.InputJsonValue } : {}),
    },
  });
  return proposalDTO(row, budget.revision);
}

type ProposalRow = Awaited<ReturnType<typeof prisma.budgetProposal.findFirstOrThrow>>;

export function proposalDTO(p: ProposalRow, currentRevision: number) {
  return {
    id: p.id,
    source: p.source,
    prompt: p.prompt,
    explanation: p.explanation,
    status: p.status,
    baseRevision: p.baseRevision,
    stale: p.status === "open" && p.baseRevision !== currentRevision,
    changes: p.changes as unknown as EvaluatedChange[],
    questions: storedQuestions(p.questions),
    createdAt: p.createdAt.toISOString(),
  };
}
export type ProposalDTO = ReturnType<typeof proposalDTO>;

export async function getProposal(userId: string, budgetId: string, proposalId: string) {
  const budget = await ownedBudget(userId, budgetId);
  const p = await prisma.budgetProposal.findFirst({ where: { id: proposalId, budgetId } });
  if (!p) throw new StewardshipError("Proposal not found", 404, "NOT_FOUND");
  return { budget, proposal: p };
}

/** Re-evaluate a stale proposal against the budget as it is now. */
export async function recalculateProposal(userId: string, budgetId: string, proposalId: string) {
  const { budget, proposal } = await getProposal(userId, budgetId, proposalId);
  if (proposal.status !== "open") throw new StewardshipError("This proposal was already decided.");
  const specs = (proposal.changes as unknown as EvaluatedChange[]).map((c) => c.spec);
  const changes = evaluateChanges(specs, await currentLines(budgetId));
  const row = await prisma.budgetProposal.update({
    where: { id: proposalId },
    data: { changes: changes as unknown as Prisma.InputJsonValue, baseRevision: budget.revision },
  });
  return proposalDTO(row, budget.revision);
}

export async function cancelProposal(userId: string, budgetId: string, proposalId: string, status: "cancelled" | "rejected" = "cancelled") {
  const { budget, proposal } = await getProposal(userId, budgetId, proposalId);
  if (proposal.status !== "open") return proposalDTO(proposal, budget.revision);
  const row = await prisma.budgetProposal.update({ where: { id: proposalId }, data: { status, decidedAt: new Date() } });
  return proposalDTO(row, budget.revision);
}

/**
 * Apply only the accepted changes. Refuses a stale proposal (the budget changed since
 * it was evaluated) so the user always approves numbers that match the current plan.
 * Edits that change amounts from a month onward use "this and future months" scope.
 */
export async function applyProposal(
  userId: string,
  budgetId: string,
  proposalId: string,
  acceptedIds: string[],
  edits: Record<string, { amount?: number; startMonth?: Ym }> = {}
) {
  const { budget, proposal } = await getProposal(userId, budgetId, proposalId);
  if (proposal.status !== "open") throw new StewardshipError("This proposal was already decided.");
  if (proposal.baseRevision !== budget.revision) {
    throw new StewardshipError("The budget changed after this proposal was made. Recalculate it before approving.", 409, "STALE");
  }
  const changes = proposal.changes as unknown as EvaluatedChange[];
  const accepted = new Set(acceptedIds);
  const lines = await currentLines(budgetId);
  // A debt deleted since the proposal was made is simply not linked.
  const ownDebts = new Set((await prisma.debt.findMany({ where: { userId }, select: { id: true } })).map((d) => d.id));
  const debtLink = (id: string | undefined) => (id && ownDebts.has(id) ? id : undefined);
  await snapshot(budgetId, "before-proposal");
  const { updateLine, createLine } = await import("./service");
  const { fileByPayee, fileByShares } = await import("./activity");
  let revision = budget.revision;
  let filed = 0;
  // Split payees are filed after every line exists, since one payment can span several new lines.
  const splits = new Map<string, { lineId: string; percent: number }[]>();
  const addShares = (lineId: string, list?: { key: string; percent: number }[]) => {
    for (const sh of list ?? []) splits.set(sh.key, [...(splits.get(sh.key) ?? []), { lineId, percent: sh.percent }]);
  };
  const results: EvaluatedChange[] = [];

  for (const c of changes) {
    if (!accepted.has(c.id)) {
      results.push({ ...c, status: "rejected" });
      continue;
    }
    const edit = edits[c.id] ?? {};
    const spec = { ...c.spec, ...(edit.amount != null && "amount" in c.spec ? { amount: edit.amount } : {}), ...(edit.startMonth && "startMonth" in c.spec ? { startMonth: edit.startMonth } : {}) } as ChangeSpec;
    if (spec.op === "mark_transfer") {
      filed += await fileByPayee(budgetId, spec.matchKeys, { isTransfer: true });
      results.push({ ...c, spec, status: "accepted" });
      continue;
    }
    if (spec.op === "add_line") {
      const r = await createLine(
        userId,
        budgetId,
        {
          group: spec.group,
          name: spec.name,
          category: spec.category ?? null,
          amount: spec.amount,
          schedule: spec.schedule,
          intervalMonths: spec.schedule === "CUSTOM" ? (spec.intervalMonths ?? null) : null,
          fromSavings: spec.fromSavings ?? false,
          debtId: debtLink(spec.debtId) ?? null,
          dueDay: spec.dueDay ?? null,
          effectiveFrom: spec.startMonth,
          note: spec.assumption ?? null,
        },
        revision
      );
      revision = r.revision;
      if (spec.matchKeys?.length) filed += await fileByPayee(budgetId, spec.matchKeys, { lineId: r.line.id });
      addShares(r.line.id, spec.shares);
      results.push({ ...c, spec, status: "accepted" });
      continue;
    }
    const line = lines.find((l) => l.id === spec.lineId);
    if (!line) throw new StewardshipError(`"${c.lineName}" no longer exists. Recalculate the proposal.`, 409, "STALE");
    if (line.locked) throw new StewardshipError(`"${line.name}" is locked. Unlock it or leave that change unchecked.`, 409, "LOCKED");
    const forward = (m: Ym) => (budget.status === "ACTIVE" ? { scope: "forward" as const, month: m } : { scope: "all" as const });
    if (spec.op === "set_amount" || spec.op === "adjust_percent") {
      const amount = spec.op === "set_amount" ? spec.amount : (line.amount ?? 0) + scale(line.amount ?? 0, spec.percent, 100);
      const startsLater = spec.startMonth > line.effectiveFrom;
      const r = await updateLine(userId, budgetId, line.id, { amount }, startsLater ? { scope: "forward", month: spec.startMonth } : forward(spec.startMonth), revision);
      revision = r.revision;
      if (spec.op === "set_amount") {
        const meta: { category?: string; name?: string; fromSavings?: boolean; debtId?: string } = {};
        if (debtLink(spec.debtId) && spec.debtId !== line.debtId) meta.debtId = spec.debtId;
        if (spec.category && spec.category !== line.category) meta.category = spec.category;
        if (spec.fromSavings !== undefined && spec.fromSavings !== line.fromSavings) meta.fromSavings = spec.fromSavings;
        if (spec.rename && spec.rename !== line.name) meta.name = spec.rename;
        if (Object.keys(meta).length) revision = (await updateLine(userId, budgetId, line.id, meta, {}, revision)).revision;
        if (spec.matchKeys?.length) filed += await fileByPayee(budgetId, spec.matchKeys, { lineId: line.id });
        addShares(line.id, spec.shares);
      }
    } else if (spec.op === "mark_one_time") {
      const r = await updateLine(userId, budgetId, line.id, { schedule: "ONE_TIME" }, {}, revision);
      revision = r.revision;
    } else if (spec.op === "end_line") {
      const end = addMonthsYm(spec.startMonth, -1);
      if (end < line.effectiveFrom) {
        // Never started (e.g. a lumped line replaced in a draft): remove it. Undo from version history.
        const { deleteLine } = await import("./service");
        revision = (await deleteLine(userId, budgetId, line.id, {}, revision)).revision;
        // Its automatically filed records go back to unfiled unless a new line claimed them above.
        await prisma.budgetTransaction.updateMany({ where: { budgetId, lineId: line.id, userEditedAt: null }, data: { lineId: null } });
      } else {
        const r = await updateLine(userId, budgetId, line.id, { effectiveTo: end }, {}, revision);
        revision = r.revision;
      }
    }
    results.push({ ...c, spec, status: "accepted" });
  }

  if (splits.size) filed += await fileByShares(budgetId, splits);
  const anyAccepted = results.some((r) => r.status === "accepted");
  const row = await prisma.budgetProposal.update({
    where: { id: proposalId },
    data: {
      status: !anyAccepted ? "rejected" : results.every((r) => r.status === "accepted") ? "applied" : "partial",
      decidedAt: new Date(),
      changes: results as unknown as Prisma.InputJsonValue,
    },
  });
  if (anyAccepted) await snapshot(budgetId, "proposal-applied");
  return { proposal: proposalDTO(row, revision), revision, filed };
}

/**
 * Write history-based evidence onto lines (Historical average and Suggested columns).
 * Never touches a line's own amount, a locked line, or a removed suggestion: a
 * suggestion key whose line was deleted stays deleted.
 */
export async function applySuggestionEvidence(
  budgetId: string,
  evidence: { key: string; group: LineGroup; name: string; historicalAvg: Minor | null; suggested: Minor | null; reason: string }[],
  startMonth: Ym
) {
  const existing = await prisma.budgetLine.findMany({ where: { budgetId }, select: { id: true, suggestionKey: true, name: true, deletedAt: true, locked: true, group: true } });
  let created = 0;
  let updated = 0;
  for (const e of evidence) {
    const byKey = existing.find((l) => l.suggestionKey === e.key);
    if (byKey?.deletedAt) continue; // removed by the user: stays removed
    const target = byKey ?? existing.find((l) => !l.deletedAt && l.group === e.group && l.name.toLowerCase() === e.name.toLowerCase());
    if (target) {
      if (target.locked) continue;
      await prisma.budgetLine.update({
        where: { id: target.id },
        data: {
          historicalAvg: e.historicalAvg == null ? null : BigInt(e.historicalAvg),
          suggested: e.suggested == null ? null : BigInt(e.suggested),
          suggestionReason: e.reason,
          suggestionKey: e.key,
        },
      });
      updated++;
    } else {
      // New suggested line: the plan amount starts at the suggestion but is clearly marked as not yet edited.
      await prisma.budgetLine.create({
        data: {
          budgetId,
          group: e.group,
          name: e.name,
          amount: e.suggested == null ? null : BigInt(e.suggested),
          historicalAvg: e.historicalAvg == null ? null : BigInt(e.historicalAvg),
          suggested: e.suggested == null ? null : BigInt(e.suggested),
          suggestionKey: e.key,
          suggestionReason: e.reason,
          effectiveFrom: dbDate(`${startMonth}-01`),
          sortOrder: 1000 + created,
        },
      });
      created++;
    }
  }
  if (created || updated) await prisma.budget.update({ where: { id: budgetId }, data: { revision: { increment: 1 } } });
  return { created, updated };
}

export { ymOf };

/** The lender or company a payee name points to: its first word, e.g. "HEARTHSTONE LN 0000" and "Hearthstone Lending" are both "hearthstone". */
const lenderOf = (label: string) => (label.toLowerCase().match(/[a-z0-9]+/g) ?? [label.toLowerCase()])[0];

/**
 * One question per lender or account. The model sometimes asks one question about
 * several lenders ("What are the Hearthstone, Riverbend and Northpeak payments for?"), which
 * forces one answer for different debts; those are split up here. Payee names that are
 * the same lender (two spellings of one bank) stay together.
 */
export function splitQuestions(
  qs: { question: string; payees: string[]; options: string[] }[],
  byId: Map<string, { key: string; label: string }>
): ProposalQuestion[] {
  const out: ProposalQuestion[] = [];
  const asked = new Set<string>();
  for (const q of qs) {
    const options = [...new Set(q.options.map((o) => o.trim().slice(0, 60)).filter(Boolean))].slice(0, 5);
    const payees = [...new Set(q.payees)].map((id) => byId.get(id)).filter((p): p is NonNullable<typeof p> => !!p && !asked.has(p.key));
    const groups = new Map<string, { key: string; label: string }[]>();
    for (const p of payees) groups.set(lenderOf(p.label), [...(groups.get(lenderOf(p.label)) ?? []), p]);
    for (const group of groups.values()) {
      group.forEach((p) => asked.add(p.key));
      const question = groups.size === 1 ? q.question.trim().slice(0, 200) : `What is the ${group[0].label} payment for?`;
      if (!question) continue;
      out.push({ id: `q${out.length + 1}`, question, options, payees: group.map((p) => ({ key: p.key, label: p.label })) });
      if (out.length >= 10) return out;
    }
  }
  return out;
}

/**
 * Questions as saved on a proposal, split one per lender. Proposals saved before
 * questions were split may still ask about several lenders at once; splitting
 * here is deterministic, so the page and saving answers see the same ids.
 */
export function storedQuestions(raw: unknown): ProposalQuestion[] {
  const qs = (Array.isArray(raw) ? raw : []) as ProposalQuestion[];
  const byId = new Map(qs.flatMap((q) => q.payees.map((x) => [x.key, x] as const)));
  return splitQuestions(qs.map((q) => ({ question: q.question, options: q.options, payees: q.payees.map((x) => x.key) })), byId);
}

/** ", every 6 months" for schedules that skip months; nothing for monthly or more often. */
function howOften(schedule: Schedule, intervalMonths?: number | null): string {
  if (schedule === "QUARTERLY") return ", every 3 months";
  if (schedule === "ANNUAL") return ", once a year";
  if (schedule === "CUSTOM" && intervalMonths) return intervalMonths === 24 ? ", every 2 years" : `, every ${intervalMonths} months`;
  return "";
}
