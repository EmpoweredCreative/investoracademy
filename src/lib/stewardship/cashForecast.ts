/**
 * A dated cash forecast: start from the actual bank balance as of a date, then apply
 * expected events on their real dates. Past activity is already inside the balance,
 * so only events after the as-of date are applied (no double counting).
 */
import type { Minor } from "./money";
import { formatMoney } from "./money";
import { addDays, formatDay, type Ymd } from "./months";

export interface CashEvent {
  date: Ymd;
  /** + in, − out */
  amount: Minor;
  label: string;
  kind: "income" | "receivable" | "expense" | "debt" | "allocation";
  /** Receivables can arrive late; scheduled income/expenses can't be "late" in the scenario. */
  canBeLate?: boolean;
}

export interface CashPoint {
  date: Ymd;
  balance: Minor;
  events: CashEvent[];
}

export interface CashForecast {
  start: { date: Ymd; balance: Minor };
  points: CashPoint[];
  lowest: { date: Ymd; balance: Minor };
  /** Money in vs out across the window. */
  inflow: Minor;
  outflow: Minor;
}

export function forecastCash(
  start: { date: Ymd; balance: Minor },
  events: CashEvent[],
  days: number,
  opts: { lateReceiptsDays?: number } = {}
): CashForecast {
  const end = addDays(start.date, days);
  const shifted = events
    .map((e) => (opts.lateReceiptsDays && e.canBeLate ? { ...e, date: addDays(e.date, opts.lateReceiptsDays) } : e))
    .filter((e) => e.date > start.date && e.date <= end)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.amount - b.amount));
  const points: CashPoint[] = [];
  let balance = start.balance;
  let lowest = { date: start.date, balance };
  let inflow = 0;
  let outflow = 0;
  for (const e of shifted) {
    balance += e.amount;
    if (e.amount >= 0) inflow += e.amount;
    else outflow += -e.amount;
    const last = points[points.length - 1];
    if (last && last.date === e.date) {
      last.balance = balance;
      last.events.push(e);
    } else points.push({ date: e.date, balance, events: [e] });
    if (balance < lowest.balance) lowest = { date: e.date, balance };
  }
  return { start, points, lowest, inflow, outflow };
}

export interface ShortfallInsight {
  tone: "calm" | "attention";
  title: string;
  body: string;
  /** Money due in the window and money available now. */
  available: Minor;
  due: Minor;
  /** How far below zero the balance could go if expected receipts are late (0 when fine). */
  shortIfLate: Minor;
}

/**
 * "You have $18,450 available and $21,200 due over the next 14 days. If expected
 * payments arrive late, you could be $2,750 short."
 */
export function shortfallInsight(
  start: { date: Ymd; balance: Minor },
  events: CashEvent[],
  days = 14,
  currency = "USD"
): ShortfallInsight {
  const window = events.filter((e) => e.date > start.date && e.date <= addDays(start.date, days));
  const due = window.filter((e) => e.amount < 0).reduce((s, e) => s - e.amount, 0);
  const late = forecastCash(start, events, days, { lateReceiptsDays: days + 1 });
  const onTime = forecastCash(start, events, days);
  const shortIfLate = Math.max(0, -late.lowest.balance);
  const shortOnTime = Math.max(0, -onTime.lowest.balance);
  const fmt = (n: Minor) => formatMoney(n, { currency, cents: n % 100 !== 0 });
  const lead = `You have ${fmt(start.balance)} available and ${fmt(due)} due over the next ${days} days.`;
  if (shortOnTime > 0) {
    return {
      tone: "attention",
      title: `Possible shortfall on ${formatDay(onTime.lowest.date)}`,
      body: `${lead} Based on scheduled activity, the balance could fall ${fmt(shortOnTime)} below zero.`,
      available: start.balance,
      due,
      shortIfLate,
    };
  }
  if (shortIfLate > 0) {
    return {
      tone: "attention",
      title: "Tight if payments arrive late",
      body: `${lead} If expected payments arrive late, you could be ${fmt(shortIfLate)} short.`,
      available: start.balance,
      due,
      shortIfLate,
    };
  }
  return {
    tone: "calm",
    title: "Covered for the next two weeks",
    body: `${lead} Scheduled activity stays above zero even if expected payments arrive late.`,
    available: start.balance,
    due,
    shortIfLate: 0,
  };
}
