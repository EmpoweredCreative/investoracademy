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

  const usable = rows.filter((r) => !r.pending && !r.excluded && !r.isTransfer && !parents.has(r.id));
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
    };
    b.amounts.push(Math.abs(amount));
    if (inPeriod(date)) b.periodTotal += Math.abs(amount);
    b.months.add(date.slice(0, 7));
    b.days.push(Number(date.slice(8, 10)));
    if (date > b.last) b.last = date;
    if (r.lineId) b.filed.set(r.lineId, (b.filed.get(r.lineId) ?? 0) + 1);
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
      filedUnder: filed && filed[1] * 2 > b.amounts.length ? (lineName.get(filed[0]) ?? null) : null,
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

/**
 * File this budget's transactions from the given payees. Only records that aren't filed
 * yet and that the user hasn't edited are touched, so manual choices always win.
 */
export async function fileByPayee(budgetId: string, keys: string[], patch: { lineId: string } | { isTransfer: true }) {
  if (keys.length === 0) return 0;
  const wanted = new Set(keys);
  const rows = await prisma.budgetTransaction.findMany({
    where: { budgetId, lineId: null, userEditedAt: null, isTransfer: false },
    select: { id: true, amount: true, description: true, counterparty: true },
  });
  const ids = rows.filter((r) => wanted.has(`${Number(r.amount) > 0 ? "in" : "out"}:${payeeKey(r)}`)).map((r) => r.id);
  if (ids.length === 0) return 0;
  const res = await prisma.budgetTransaction.updateMany({
    where: { id: { in: ids }, budgetId },
    data: patch,
  });
  return res.count;
}

/**
 * After a sync: file each new, unfiled transaction the way the most recent earlier one
 * from the same payee was filed (a line, or a transfer the user marked). Deterministic;
 * no AI involved.
 */
export async function fileLikeBefore(budgetId: string, newIds: string[]) {
  if (newIds.length === 0) return 0;
  const fresh = await prisma.budgetTransaction.findMany({
    where: {
      id: { in: newIds },
      budgetId,
      lineId: null,
      userEditedAt: null,
      isTransfer: false,
    },
    select: { id: true, amount: true, description: true, counterparty: true },
  });
  if (fresh.length === 0) return 0;
  const [prior, liveLines] = await Promise.all([
    prisma.budgetTransaction.findMany({
      where: {
        budgetId,
        id: { notIn: newIds },
        OR: [{ lineId: { not: null } }, { isTransfer: true, userEditedAt: { not: null } }],
      },
      select: {
        amount: true,
        description: true,
        counterparty: true,
        lineId: true,
        isTransfer: true,
        date: true,
      },
      orderBy: { date: "desc" },
    }),
    prisma.budgetLine.findMany({
      where: { budgetId, deletedAt: null },
      select: { id: true },
    }),
  ]);
  const live = new Set(liveLines.map((l) => l.id));
  const memory = new Map<string, { lineId: string | null; isTransfer: boolean }>();
  for (const p of prior) {
    const k = `${Number(p.amount) > 0 ? "in" : "out"}:${payeeKey(p)}`;
    if (memory.has(k)) continue;
    if (p.lineId && !live.has(p.lineId)) continue;
    memory.set(k, { lineId: p.lineId, isTransfer: p.isTransfer && !p.lineId });
  }
  let filed = 0;
  for (const t of fresh) {
    const m = memory.get(`${Number(t.amount) > 0 ? "in" : "out"}:${payeeKey(t)}`);
    if (!m) continue;
    await prisma.budgetTransaction.update({
      where: { id: t.id },
      data: m.lineId ? { lineId: m.lineId } : { isTransfer: true },
    });
    filed++;
  }
  return filed;
}
