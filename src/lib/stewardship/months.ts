/**
 * Calendar helpers on plain "YYYY-MM-DD" and "YYYY-MM" strings, so time zones never
 * shift a date. Months are identified by "YYYY-MM".
 */

export type Ymd = string;
export type Ym = string;

export const ymOf = (date: Ymd | Date): Ym =>
  typeof date === "string" ? date.slice(0, 7) : date.toISOString().slice(0, 7);

export const firstOf = (ym: Ym): Ymd => `${ym}-01`;

export function addMonthsYm(ym: Ym, n: number): Ym {
  const [y, m] = ym.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  const yy = Math.floor(idx / 12);
  const mm = (idx % 12) + 1;
  return `${String(yy).padStart(4, "0")}-${String(mm).padStart(2, "0")}`;
}

export function daysInMonth(ym: Ym): number {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export const lastOf = (ym: Ym): Ymd => `${ym}-${String(daysInMonth(ym)).padStart(2, "0")}`;

export function monthsBetween(from: Ym, to: Ym): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

export function monthList(from: Ym, to: Ym): Ym[] {
  const out: Ym[] = [];
  for (let m = from; m <= to; m = addMonthsYm(m, 1)) out.push(m);
  return out;
}

export function addDays(ymd: Ymd, n: number): Ymd {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const dayDiff = (a: Ymd, b: Ymd) =>
  Math.round((new Date(b + "T00:00:00Z").getTime() - new Date(a + "T00:00:00Z").getTime()) / 86_400_000);

/** Clamp a day-of-month into a month: day 31 in February lands on the 28th/29th. */
export const dayIn = (ym: Ym, day: number): Ymd =>
  `${ym}-${String(Math.min(Math.max(1, day), daysInMonth(ym))).padStart(2, "0")}`;

/** Today in a time zone as YYYY-MM-DD. */
export const todayIn = (timeZone: string, now = new Date()): Ymd => now.toLocaleDateString("en-CA", { timeZone });

export const dbDate = (ymd: Ymd) => new Date(ymd + "T00:00:00.000Z");
export const fromDbDate = (d: Date | null | undefined): Ymd | null => (d ? d.toISOString().slice(0, 10) : null);

export function formatMonth(ym: Ym, style: "long" | "short" = "long"): string {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", {
    month: style,
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatDay(ymd: Ymd, withYear = false): string {
  return new Date(ymd + "T00:00:00Z").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}
