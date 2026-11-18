/**
 * Debt reduction from balance readings: the starting balance the user entered,
 * then balances their banks report (or later edits). Pure functions.
 *
 * - Since start: first reading of each debt minus its latest balance.
 * - By month: balance at the end of the previous month minus balance at the end
 *   of the month. A month-end balance is a reading within 3 days of it, or a
 *   straight line between the readings on either side. Months before a debt's
 *   first reading are unknown rather than guessed.
 */

export interface DebtReadings {
  /** Balance readings, any order (YYYY-MM-DD). */
  readings: { date: string; balance: number }[];
  /** Balance now. `estimated` when it's projected from payments, not read. */
  now: { date: string; balance: number; estimated: boolean };
}

export interface DebtProgress {
  /** Earliest starting reading across debts (YYYY-MM-DD), or null with no readings. */
  since: string | null;
  startTotal: number;
  nowTotal: number;
  /** Paid down since the starting balances (negative = debt grew). */
  sinceStart: number;
  /** Reduction per month (YYYY-MM) where every debt's month is known. */
  months: Record<string, number>;
  /** Some current balance is projected rather than read from a bank or entry. */
  estimated: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const ms = (d: string) => Date.parse(d + "T00:00:00Z");
const DAY = 86_400_000;

function shift(ym: string, n: number) {
  const [y, m] = ym.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}
const lastDay = (ym: string) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  return `${ym}-${String(d).padStart(2, "0")}`;
};

/** All readings plus "now", oldest first, one per day. */
function timeline(d: DebtReadings) {
  const byDay = new Map(d.readings.map((r) => [r.date, r.balance]));
  if (!byDay.has(d.now.date) || !d.now.estimated) byDay.set(d.now.date, d.now.balance);
  return [...byDay.entries()].map(([date, balance]) => ({ t: ms(date), balance })).sort((a, b) => a.t - b.t);
}

/** Balance on a day, from a nearby reading or between two readings; null outside the readings. */
export function balanceOn(d: DebtReadings, date: string): number | null {
  const pts = timeline(d);
  const t = ms(date);
  let near: { gap: number; balance: number } | null = null;
  for (const p of pts) {
    const gap = Math.abs(p.t - t);
    if (gap <= 3 * DAY && (!near || gap < near.gap)) near = { gap, balance: p.balance };
  }
  if (near) return near.balance;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (a.t <= t && t <= b.t) return a.balance + ((b.balance - a.balance) * (t - a.t)) / (b.t - a.t);
  }
  return null;
}

/** Reduction for each debt and month from the first reading's month through `currentMonth`. */
export function debtProgress(debts: DebtReadings[], currentMonth: string): DebtProgress {
  const starts = debts.map((d) => timeline(d)[0]).filter(Boolean);
  const startTotal = round2(starts.reduce((s, p) => s + p.balance, 0));
  const nowTotal = round2(debts.reduce((s, d) => s + d.now.balance, 0));
  const since = starts.length ? new Date(Math.min(...starts.map((p) => p.t))).toISOString().slice(0, 10) : null;

  const months: Record<string, number> = {};
  if (since) {
    for (let ym = since.slice(0, 7); ym <= currentMonth; ym = shift(ym, 1)) {
      let total = 0;
      let known = true;
      for (const d of debts) {
        const before = balanceOn(d, lastDay(shift(ym, -1)));
        const after = ym === currentMonth ? d.now.balance : balanceOn(d, lastDay(ym));
        if (before == null || after == null) {
          known = false;
          break;
        }
        total += before - after;
      }
      if (known && debts.length) months[ym] = round2(total);
    }
  }

  return {
    since,
    startTotal,
    nowTotal,
    sinceStart: round2(startTotal - nowTotal),
    months,
    estimated: debts.some((d) => d.now.estimated),
  };
}
