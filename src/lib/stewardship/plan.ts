/**
 * The deterministic calculation layer for budgets: planned, actual, remaining and
 * forecast amounts. Pure functions over plain data in integer cents. AI never
 * computes money; it only proposes inputs that these functions evaluate.
 *
 * Definitions (used everywhere, shown in the UI):
 *  - Income: money planned/received from income lines.
 *  - Spending: expense lines plus debt-service lines.
 *  - Surplus before allocations = income − spending.
 *  - Allocations: planned moves to savings, reserves or investments. They are not spending.
 *  - Unallocated = surplus before allocations − allocations.
 * A transfer classified to an allocation line counts once, as an allocation. A transfer
 * with no line is cash moving between your own accounts and counts nowhere.
 */
import type { Minor } from "./money";
import { addDays, addMonthsYm, dayIn, daysInMonth, monthsBetween, type Ym, type Ymd } from "./months";

export type LineGroup = "INCOME" | "EXPENSE" | "DEBT_SERVICE" | "ALLOCATION";
export type Schedule = "WEEKLY" | "BIWEEKLY" | "SEMIMONTHLY" | "MONTHLY" | "QUARTERLY" | "ANNUAL" | "ONE_TIME" | "CUSTOM";

export const GROUP_ORDER: LineGroup[] = ["INCOME", "EXPENSE", "DEBT_SERVICE", "ALLOCATION"];

export interface PlanLine {
  id: string;
  group: LineGroup;
  name: string;
  /** Per occurrence; null = not set. */
  amount: Minor | null;
  schedule: Schedule;
  intervalMonths?: number | null;
  dueDay?: number | null;
  /** YYYY-MM */
  effectiveFrom: Ym;
  effectiveTo?: Ym | null;
  included: boolean;
  /** Paid from savings or another fund: listed with its dates, left out of monthly totals and the cash forecast. */
  fromSavings?: boolean;
  /** month (YYYY-MM) → amount for that month */
  overrides?: Record<Ym, Minor>;
}

export interface Txn {
  id: string;
  date: Ymd;
  /** + in, − out */
  amount: Minor;
  lineId: string | null;
  excluded?: boolean;
  isTransfer?: boolean;
  pending?: boolean;
  /** true when this record has split children (it then stops counting itself) */
  isSplitParent?: boolean;
}

const PER_YEAR: Record<Exclude<Schedule, "ONE_TIME" | "CUSTOM">, number> = {
  WEEKLY: 52,
  BIWEEKLY: 26,
  SEMIMONTHLY: 24,
  MONTHLY: 12,
  QUARTERLY: 4,
  ANNUAL: 1,
};

/** Is the line in effect in this month? */
export const activeIn = (line: Pick<PlanLine, "effectiveFrom" | "effectiveTo">, ym: Ym) =>
  ym >= line.effectiveFrom && (!line.effectiveTo || ym <= line.effectiveTo);

/**
 * Real dates a line lands on within a month. Weekly and biweekly items are anchored
 * to the first occurrence in the line's starting month (dueDay, else the 1st), so a
 * month can hold 4 or 5 weekly items or 2 or 3 biweekly ones.
 */
export function occurrences(line: PlanLine, ym: Ym): Ymd[] {
  if (!activeIn(line, ym)) return [];
  const day = line.dueDay ?? 1;
  const since = monthsBetween(line.effectiveFrom, ym);
  switch (line.schedule) {
    case "MONTHLY":
      return [dayIn(ym, day)];
    case "SEMIMONTHLY": {
      const second = Math.min(day + 15, daysInMonth(ym));
      return [dayIn(ym, day), dayIn(ym, second)];
    }
    case "QUARTERLY":
      return since % 3 === 0 ? [dayIn(ym, day)] : [];
    case "ANNUAL":
      return since % 12 === 0 ? [dayIn(ym, day)] : [];
    case "CUSTOM": {
      const every = Math.max(1, line.intervalMonths ?? 1);
      return since % every === 0 ? [dayIn(ym, day)] : [];
    }
    case "ONE_TIME":
      return since === 0 ? [dayIn(ym, day)] : [];
    case "WEEKLY":
    case "BIWEEKLY": {
      const step = line.schedule === "WEEKLY" ? 7 : 14;
      const anchor = dayIn(line.effectiveFrom, day);
      const first = `${ym}-01`;
      const last = `${ym}-${String(daysInMonth(ym)).padStart(2, "0")}`;
      const out: Ymd[] = [];
      // Jump close to the month, then walk.
      const gap = Math.max(0, Math.floor(daysFrom(anchor, first) / step) - 1);
      for (let d = addDays(anchor, gap * step); d <= last; d = addDays(d, step)) if (d >= first) out.push(d);
      return out;
    }
  }
}

const daysFrom = (a: Ymd, b: Ymd) =>
  Math.round((new Date(b + "T00:00:00Z").getTime() - new Date(a + "T00:00:00Z").getTime()) / 86_400_000);

/** Planned amount for one month (overrides win; excluded lines plan nothing). Null when the amount isn't set. */
export function plannedFor(line: PlanLine, ym: Ym): Minor | null {
  if (!line.included || !activeIn(line, ym)) return 0;
  const override = line.overrides?.[ym];
  if (override != null) return override;
  if (line.amount == null) return null;
  return line.amount * occurrences(line, ym).length;
}

/** The first date on or after `from` that a line lands on, looking up to five years ahead. */
export function nextDue(line: PlanLine, from: Ymd): Ymd | null {
  let ym = from.slice(0, 7) as Ym;
  for (let i = 0; i <= 60; i++, ym = addMonthsYm(ym, 1)) {
    const d = occurrences(line, ym).find((x) => x >= from);
    if (d) return d;
  }
  return null;
}

/** Long-run monthly equivalent of a line (for "per month" hints): weekly × 52 / 12 etc. */
export function monthlyEquivalent(line: Pick<PlanLine, "amount" | "schedule" | "intervalMonths">): Minor | null {
  if (line.amount == null) return null;
  if (line.schedule === "ONE_TIME") return 0;
  if (line.schedule === "CUSTOM") return Math.round(line.amount / Math.max(1, line.intervalMonths ?? 1));
  return Math.round((line.amount * PER_YEAR[line.schedule]) / 12);
}

/** Does a transaction count toward actuals? */
export const counts = (t: Txn) => !t.excluded && !t.isSplitParent;

/** Actual for a line in a month, expressed as a positive amount in the line's direction. */
export function actualFor(line: Pick<PlanLine, "id" | "group">, ym: Ym, txns: Txn[], opts: { includePending?: boolean } = {}): Minor {
  let total = 0;
  for (const t of txns) {
    if (t.lineId !== line.id || !counts(t) || t.date.slice(0, 7) !== ym) continue;
    if (t.pending && !opts.includePending) continue;
    total += line.group === "INCOME" ? t.amount : -t.amount;
  }
  return total;
}

export interface LineMonth {
  lineId: string;
  group: LineGroup;
  name: string;
  planned: Minor | null;
  actual: Minor;
  /** For spending: planned − actual (negative = over). For income: still expected. */
  remaining: Minor | null;
  forecast: Minor;
  /** The forecast includes amounts not yet seen. */
  forecastIsEstimate: boolean;
  /** Planned dates still ahead of the as-of date. */
  upcoming: Ymd[];
}

/**
 * One line's month. Forecast = actual to date + what's still expected, never a full
 * month estimate on top of what's already happened: max(actual, planned) while the
 * month is open, actual once it's over.
 */
export function lineMonth(line: PlanLine, ym: Ym, txns: Txn[], asOf: Ymd): LineMonth {
  const planned = plannedFor(line, ym);
  const actual = actualFor(line, ym, txns);
  const monthOver = asOf.slice(0, 7) > ym;
  const notStarted = asOf.slice(0, 7) < ym;
  const plan = planned ?? 0;
  const forecast = monthOver ? actual : Math.max(actual, plan);
  return {
    lineId: line.id,
    group: line.group,
    name: line.name,
    planned,
    actual,
    remaining: planned == null ? null : planned - actual,
    forecast,
    forecastIsEstimate: !monthOver && forecast > actual,
    upcoming: line.included ? occurrences(line, ym).filter((d) => (notStarted ? true : d > asOf)) : [],
  };
}

export interface Totals {
  income: Minor;
  expenses: Minor;
  debtService: Minor;
  /** expenses + debt service */
  spending: Minor;
  surplusBeforeAllocations: Minor;
  allocations: Minor;
  unallocated: Minor;
}

export function totalsFrom(byGroup: Record<LineGroup, Minor>): Totals {
  const spending = byGroup.EXPENSE + byGroup.DEBT_SERVICE;
  const surplus = byGroup.INCOME - spending;
  return {
    income: byGroup.INCOME,
    expenses: byGroup.EXPENSE,
    debtService: byGroup.DEBT_SERVICE,
    spending,
    surplusBeforeAllocations: surplus,
    allocations: byGroup.ALLOCATION,
    unallocated: surplus - byGroup.ALLOCATION,
  };
}

export interface MonthSummary {
  month: Ym;
  asOf: Ymd;
  lines: LineMonth[];
  planned: Totals;
  actual: Totals;
  forecast: Totals;
  /** Lines with no amount yet: totals are incomplete while any exist. */
  unsetLines: string[];
  /** Money out with no line: shown so it isn't silently dropped. */
  unclassifiedOut: Minor;
  unclassifiedIn: Minor;
  /** Expense + debt lines: planned − actual, floored per line at 0 (what's left to spend). */
  spendingLeft: Minor;
  /** Income lines: planned − actual, floored at 0. */
  incomeStillExpected: Minor;
}

const zero = (): Record<LineGroup, Minor> => ({ INCOME: 0, EXPENSE: 0, DEBT_SERVICE: 0, ALLOCATION: 0 });

export function summarizeMonth(lines: PlanLine[], txns: Txn[], ym: Ym, asOf: Ymd): MonthSummary {
  const planned = zero();
  const actual = zero();
  const forecast = zero();
  const rows: LineMonth[] = [];
  const unset: string[] = [];
  let spendingLeft = 0;
  let incomeStillExpected = 0;
  for (const line of lines) {
    if (!activeIn(line, ym)) continue;
    const lm = lineMonth(line, ym, txns, asOf);
    rows.push(lm);
    if (!line.included || line.fromSavings) continue;
    if (lm.planned == null) unset.push(line.id);
    planned[line.group] += lm.planned ?? 0;
    actual[line.group] += lm.actual;
    forecast[line.group] += lm.forecast;
    const left = Math.max(0, (lm.planned ?? 0) - lm.actual);
    if (line.group === "INCOME") incomeStillExpected += left;
    else if (line.group !== "ALLOCATION") spendingLeft += left;
  }
  const known = new Set(lines.map((l) => l.id));
  let unclassifiedOut = 0;
  let unclassifiedIn = 0;
  for (const t of txns) {
    if (!counts(t) || t.pending || t.date.slice(0, 7) !== ym) continue;
    if (t.lineId && known.has(t.lineId)) continue;
    if (t.isTransfer) continue;
    if (t.amount < 0) unclassifiedOut += -t.amount;
    else unclassifiedIn += t.amount;
  }
  return {
    month: ym,
    asOf,
    lines: rows,
    planned: totalsFrom(planned),
    actual: totalsFrom(actual),
    forecast: totalsFrom(forecast),
    unsetLines: unset,
    unclassifiedOut,
    unclassifiedIn,
    spendingLeft,
    incomeStillExpected,
  };
}

/**
 * Carryover: when on, a spending line's unused amount from earlier months adds to this
 * month's available amount (overspending reduces it). Starts from the budget's first month.
 */
export function carryoverFor(line: PlanLine, ym: Ym, txns: Txn[], startMonth: Ym): Minor {
  if (line.group === "INCOME") return 0;
  let carry = 0;
  for (let m = startMonth; m < ym; m = nextMonth(m)) {
    if (!activeIn(line, m)) continue;
    carry += (plannedFor(line, m) ?? 0) - actualFor(line, m, txns);
  }
  return carry;
}

const nextMonth = (ym: Ym) => {
  const [y, m] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};
