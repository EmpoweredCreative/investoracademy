/**
 * Bank activity, summarized by payee. This is what Foresight reads to recommend line
 * items, and how transactions get filed under the lines they belong to.
 *
 * The summary is deliberately coarse: a payee name with digits removed, direction,
 * how many times and in how many months it appeared, typical amount and day, and the
 * monthly average. Individual transactions, account names and balances stay here.
 */
import { prisma } from "@/lib/db";
import type { Minor } from "./money";
import { addMonthsYm, fromDbDate, monthList, type Ym } from "./months";
import { payeeKey, payeeLabel } from "./history";

export interface PayeeSummary {
  /** Short id sent to the model ("p1"); the real key never leaves the server. */
  id: string;
  key: string;
  label: string;
  direction: "in" | "out";
  count: number;
  monthsSeen: number;
  /** Average per month over the whole period, minor units, always positive. */
  avgPerMonth: Minor;
  /** Median single amount, minor units, positive. */
  typicalAmount: Minor;
  /** Most common day of the month, when it's consistent. */
  typicalDay: number | null;
  lastSeen: string;
  /** Name of the line most of these are already filed under, if any. */
  filedUnder: string | null;
  /** The bank's own wording when it says more than the payee name (e.g. "PAYEE ATM"), numbers removed. */
  bankText: string | null;
}

export interface ActivitySummary {
  period: { from: Ym; to: Ym; months: number };
  payees: PayeeSummary[];
  /** Records left out of the summary: transfers, pending, excluded, split originals. */
  skipped: number;
  /** Payees beyond the cap, rolled together. */
  rest: { payees: number; outPerMonth: Minor; inPerMonth: Minor } | null;
  transactions: number;
}

interface Row {
  id: string;
  date: Date;
  amount: bigint;
  description: string;
  counterparty: string | null;
  lineId: string | null;
  pending: boolean;
  excluded: boolean;
  isTransfer: boolean;
  splitParentId: string | null;
}

const MAX_PAYEES = 150;
const SPLIT = "__split__";

/**
 * Summarize up to the last 12 months of this budget's activity. Averages use complete
 * months only, unless the only activity is in the current month.
 */
export async function summarizeActivity(budgetId: string, today: string): Promise<ActivitySummary> {
  const thisMonth = today.slice(0, 7);
  const earliest = addMonthsYm(thisMonth, -12);
  const [rows, lines, splitParents] = await Promise.all([
    prisma.budgetTransaction.findMany({
      where: { budgetId, date: { gte: new Date(`${earliest}-01T00:00:00Z`) } },
      select: {
        id: true,
        date: true,
        amount: true,
        description: true,
        counterparty: true,
        lineId: true,
        pending: true,
        excluded: true,
        isTransfer: true,
        splitParentId: true,
      },
    }) as Promise<Row[]>,
    prisma.budgetLine.findMany({
      where: { budgetId, deletedAt: null },
      select: { id: true, name: true },
    }),
    prisma.budgetTransaction.findMany({
      where: { budgetId, splitParentId: { not: null } },
      select: { splitParentId: true },
      distinct: ["splitParentId"],
    }),
  ]);
  const parents = new Set(splitParents.map((s) => s.splitParentId!));
  const lineName = new Map(lines.map((l) => [l.id, l.name]));

  // Split parts are counted through their original, so a payee's count and amounts stay true.
  const usable = rows.filter((r) => !r.pending && !r.excluded && !r.isTransfer && !r.splitParentId);
  const skipped = rows.length - usable.length;
  const months = [...new Set(usable.map((r) => fromDbDate(r.date)!.slice(0, 7)))].sort();
  if (months.length === 0) {
    return {
      period: { from: thisMonth, to: thisMonth, months: 1 },
      payees: [],
      skipped,
      rest: null,
      transactions: 0,
    };
  }
  const complete = months.filter((m) => m < thisMonth);
  const from = (complete[0] ?? months[0]) as Ym;
  const to = (complete.length ? complete[complete.length - 1] : thisMonth) as Ym;
  const period = monthList(from, to);
  const inPeriod = (d: string) => d.slice(0, 7) >= from && d.slice(0, 7) <= to;

  type Bucket = {
    key: string;
    label: string;
    direction: "in" | "out";
    amounts: Minor[];
    periodTotal: Minor;
    months: Set<string>;
    days: number[];
    last: string;
    filed: Map<string, number>;
    texts: Map<string, number>;
  };
  const buckets = new Map<string, Bucket>();
  for (const r of usable) {
    const amount = Number(r.amount);
    const direction = amount > 0 ? "in" : "out";
    const key = `${direction}:${payeeKey(r)}`;
    const date = fromDbDate(r.date)!;
    const b: Bucket = buckets.get(key) ?? {
      key,
      label: payeeLabel(r),
      direction,
      amounts: [],
      periodTotal: 0,
      months: new Set(),
      days: [],
      last: date,
      filed: new Map(),
      texts: new Map(),
    };
    const text = payeeLabel({ description: r.description });
    b.texts.set(text, (b.texts.get(text) ?? 0) + 1);
    b.amounts.push(Math.abs(amount));
    if (inPeriod(date)) b.periodTotal += Math.abs(amount);
    b.months.add(date.slice(0, 7));
    b.days.push(Number(date.slice(8, 10)));
    if (date > b.last) b.last = date;
    const filedAs = parents.has(r.id) ? SPLIT : r.lineId;
    if (filedAs) b.filed.set(filedAs, (b.filed.get(filedAs) ?? 0) + 1);
    buckets.set(key, b);
  }

  const all = [...buckets.values()].sort((a, b) => b.amounts.reduce((x, y) => x + y, 0) - a.amounts.reduce((x, y) => x + y, 0));
  const top = all.slice(0, MAX_PAYEES);
  const extra = all.slice(MAX_PAYEES);
  const payees: PayeeSummary[] = top.map((b, i) => {
    const sorted = [...b.amounts].sort((x, y) => x - y);
    const dayCounts = new Map<number, number>();
    for (const d of b.days) dayCounts.set(d, (dayCounts.get(d) ?? 0) + 1);
    const [day, hits] = [...dayCounts.entries()].sort((x, y) => y[1] - x[1])[0];
    const filed = [...b.filed.entries()].sort((x, y) => y[1] - x[1])[0];
    const text = [...b.texts.entries()].sort((x, y) => y[1] - x[1])[0][0];
    return {
      id: `p${i + 1}`,
      key: b.key,
      label: b.label,
      direction: b.direction,
      count: b.amounts.length,
      monthsSeen: b.months.size,
      avgPerMonth: Math.round(b.periodTotal / period.length),
      typicalAmount: sorted[Math.floor(sorted.length / 2)],
      typicalDay: b.amounts.length >= 2 && hits / b.amounts.length >= 0.6 ? day : null,
      lastSeen: b.last,
      filedUnder: filed && filed[1] * 2 > b.amounts.length ? (filed[0] === SPLIT ? "split across several lines" : (lineName.get(filed[0]) ?? null)) : null,
      bankText: text.toLowerCase() === b.label.toLowerCase() ? null : text,
    };
  });
  const sumPer = (dir: "in" | "out") => Math.round(extra.filter((b) => b.direction === dir).reduce((a, b) => a + b.periodTotal, 0) / period.length);
  return {
    period: { from, to, months: period.length },
    payees,
    skipped,
    rest: extra.length
      ? {
          payees: extra.length,
          outPerMonth: sumPer("out"),
          inPerMonth: sumPer("in"),
        }
      : null,
    transactions: usable.length,
  };
}

/** The payee key a transaction is grouped and filed by: direction plus normalized payee. */
export const keyOf = (t: { amount: bigint | number; description: string; counterparty?: string | null }) => `${Number(t.amount) > 0 ? "in" : "out"}:${payeeKey(t)}`;

/** A transaction shown beside a question so the person can tell which payment it means. */
export type PayeeTxn = { date: string; amount: number; description: string; account: string | null };

/**
 * The last year of transactions for these payees, newest first, for showing beside
 * Foresight's questions. Split parts are left out (their original is counted), as are
 * pending and excluded records. `count` is the year's total; `recent` the last few.
 */
export async function payeeTransactions(budgetId: string, keys: string[], today: string, keep = 3) {
  const out = new Map<string, { count: number; recent: PayeeTxn[] }>(keys.map((k) => [k, { count: 0, recent: [] }]));
  if (keys.length === 0) return out;
  const rows = await prisma.budgetTransaction.findMany({
    where: { budgetId, splitParentId: null, pending: false, excluded: false, date: { gte: new Date(`${addMonthsYm(today.slice(0, 7), -12)}-01T00:00:00Z`) } },
    select: { date: true, amount: true, description: true, counterparty: true, sourceAccount: true },
    orderBy: [{ date: "desc" }, { id: "desc" }],
  });
  for (const r of rows) {
    const hit = out.get(keyOf(r));
    if (!hit) continue;
    hit.count++;
    if (hit.recent.length < keep) hit.recent.push({ date: r.date.toISOString().slice(0, 10), amount: Number(r.amount), description: r.description.slice(0, 120), account: r.sourceAccount });
  }
  return out;
}

/** Parts of a payment for a split: a line and its share in percent (1–100). */
export type Share = { lineId: string; percent: number };

/**
 * Records from these payees that may be (re)filed automatically: not edited by the user,
 * not themselves a split part, and not split by the user. A record that was filed or
 * split automatically before can be moved, which is how a corrected recommendation
 * takes effect. Splits Foresight made are undone first.
 */
async function refilable(budgetId: string, keys: Set<string>) {
  const rows = await prisma.budgetTransaction.findMany({
    where: { budgetId, userEditedAt: null, splitParentId: null, isTransfer: false, pending: false },
    select: { id: true, amount: true, description: true, counterparty: true, date: true },
  });
  const mine = rows.filter((r) => keys.has(keyOf(r)));
  if (mine.length === 0) return [];
  const parts = await prisma.budgetTransaction.findMany({
    where: { budgetId, splitParentId: { in: mine.map((m) => m.id) } },
    select: { splitParentId: true, userEditedAt: true },
  });
  const userSplit = new Set(parts.filter((p) => p.userEditedAt).map((p) => p.splitParentId!));
  const autoSplit = new Set(parts.filter((p) => !p.userEditedAt).map((p) => p.splitParentId!));
  const ok = mine.filter((m) => !userSplit.has(m.id));
  const undo = ok.filter((m) => autoSplit.has(m.id)).map((m) => m.id);
  if (undo.length) await prisma.budgetTransaction.deleteMany({ where: { budgetId, splitParentId: { in: undo } } });
  return ok;
}

/**
 * File this budget's transactions from the given payees under one line, or mark them as
 * transfers. Records you filed or split yourself are never touched.
 */
export async function fileByPayee(budgetId: string, keys: string[], patch: { lineId: string } | { isTransfer: true }) {
  if (keys.length === 0) return 0;
  const rows = await refilable(budgetId, new Set(keys));
  if (rows.length === 0) return 0;
  const res = await prisma.budgetTransaction.updateMany({
    where: { id: { in: rows.map((r) => r.id) }, budgetId },
    data: "lineId" in patch ? { lineId: patch.lineId } : { isTransfer: true, lineId: null },
  });
  return res.count;
}

/** Split amounts by percent; the cents left over go to the last part. A share under 100% leaves the rest unfiled. */
export function splitAmounts(amount: number, shares: Share[]): { amount: number; lineId: string | null }[] {
  const total = shares.reduce((a, s) => a + s.percent, 0);
  const parts = shares.map((s) => ({ amount: Math.round((amount * s.percent) / 100), lineId: s.lineId as string | null }));
  if (total < 100) parts.push({ amount: 0, lineId: null });
  const used = parts.reduce((a, p) => a + p.amount, 0);
  parts[parts.length - 1].amount += amount - used;
  return parts.filter((p) => p.amount !== 0);
}

/** Split one record into automatic parts (not marked as edited by you, so a later recommendation can redo them). */
async function autoSplit(budgetId: string, t: { id: string; amount: bigint | number; description: string; counterparty: string | null; date: Date }, shares: Share[]) {
  const parts = splitAmounts(Number(t.amount), shares);
  if (parts.length < 2) {
    await prisma.budgetTransaction.update({ where: { id: t.id }, data: { lineId: parts[0]?.lineId ?? null } });
    return;
  }
  await prisma.$transaction([
    prisma.budgetTransaction.deleteMany({ where: { splitParentId: t.id } }),
    prisma.budgetTransaction.update({ where: { id: t.id }, data: { lineId: null } }),
    ...parts.map((p, i) =>
      prisma.budgetTransaction.create({
        data: {
          budgetId,
          date: t.date,
          amount: BigInt(p.amount),
          description: `${t.description} (part ${i + 1})`,
          counterparty: t.counterparty,
          lineId: p.lineId,
          splitParentId: t.id,
          source: "split",
          externalId: `${t.id}:${i}`,
        },
      })
    ),
  ]);
}

/** Split each payment from these payees across lines by percent (e.g. a card used for groceries and gas). */
export async function fileByShares(budgetId: string, byKey: Map<string, Share[]>) {
  if (byKey.size === 0) return 0;
  const rows = await refilable(budgetId, new Set(byKey.keys()));
  const full = await prisma.budgetTransaction.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: { id: true, amount: true, description: true, counterparty: true, date: true } });
  for (const t of full) await autoSplit(budgetId, t, byKey.get(keyOf(t))!);
  return full.length;
}

/**
 * After a sync: file each new, unfiled transaction the way the most recent earlier one
 * from the same payee was filed: a line, a transfer, or a split in the same proportions.
 * Deterministic; no AI involved.
 */
export async function fileLikeBefore(budgetId: string, newIds: string[]) {
  if (newIds.length === 0) return 0;
  const fresh = await prisma.budgetTransaction.findMany({
    where: { id: { in: newIds }, budgetId, lineId: null, userEditedAt: null, isTransfer: false, splitParentId: null },
    select: { id: true, amount: true, description: true, counterparty: true, date: true },
  });
  if (fresh.length === 0) return 0;
  const [prior, children, liveLines] = await Promise.all([
    prisma.budgetTransaction.findMany({
      where: { budgetId, id: { notIn: newIds }, splitParentId: null },
      select: { id: true, amount: true, description: true, counterparty: true, lineId: true, isTransfer: true, userEditedAt: true, date: true },
      orderBy: { date: "desc" },
    }),
    prisma.budgetTransaction.findMany({ where: { budgetId, splitParentId: { not: null } }, select: { splitParentId: true, amount: true, lineId: true } }),
    prisma.budgetLine.findMany({ where: { budgetId, deletedAt: null }, select: { id: true } }),
  ]);
  const live = new Set(liveLines.map((l) => l.id));
  const partsOf = new Map<string, { amount: number; lineId: string | null }[]>();
  for (const c of children) partsOf.set(c.splitParentId!, [...(partsOf.get(c.splitParentId!) ?? []), { amount: Number(c.amount), lineId: c.lineId }]);

  type Memory = { lineId: string } | { isTransfer: true } | { shares: Share[] };
  const memory = new Map<string, Memory>();
  for (const p of prior) {
    const k = keyOf(p);
    if (memory.has(k)) continue;
    const parts = partsOf.get(p.id);
    if (parts) {
      const total = Number(p.amount);
      const shares = parts.filter((x) => x.lineId && live.has(x.lineId)).map((x) => ({ lineId: x.lineId!, percent: Math.round((x.amount / total) * 10000) / 100 }));
      if (shares.length) memory.set(k, { shares });
    } else if (p.lineId && live.has(p.lineId)) memory.set(k, { lineId: p.lineId });
    else if (p.isTransfer && p.userEditedAt) memory.set(k, { isTransfer: true });
  }
  let filed = 0;
  for (const t of fresh) {
    const m = memory.get(keyOf(t));
    if (!m) continue;
    if ("shares" in m) await autoSplit(budgetId, t, m.shares);
    else await prisma.budgetTransaction.update({ where: { id: t.id }, data: m });
    filed++;
  }
  return filed;
}

// ─── What you've told Foresight ─────────────────────────────

export const CONTEXT_KEY = "_context";

export async function listPayeeNotes(budgetId: string) {
  const rows = await prisma.budgetPayeeNote.findMany({ where: { budgetId }, orderBy: { updatedAt: "desc" } });
  return rows.map((r) => ({ id: r.id, payeeKey: r.payeeKey, label: r.label, note: r.note, updatedAt: r.updatedAt.toISOString() }));
}

export async function savePayeeNote(budgetId: string, payeeKey: string, label: string, note: string) {
  const text = note.trim().slice(0, 500);
  if (!text) {
    await prisma.budgetPayeeNote.deleteMany({ where: { budgetId, payeeKey } });
    return;
  }
  await prisma.budgetPayeeNote.upsert({
    where: { budgetId_payeeKey: { budgetId, payeeKey } },
    create: { budgetId, payeeKey, label: label.slice(0, 60), note: text },
    update: { label: label.slice(0, 60), note: text },
  });
}
