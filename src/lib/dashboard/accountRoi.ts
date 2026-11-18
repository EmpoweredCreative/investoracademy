/**
 * ROI on account size: a month's option income and dividends ÷ what the account
 * was worth going into that month. Each tracked account gets its own ROI; the
 * combined figure is total income ÷ total starting value, so a bigger account
 * weighs more, the same way a single brokerage statement would read.
 */

export interface RoiAccount {
  id: string;
  name: string;
  /** Account value now (net liquidation). */
  valueNow: number;
  /** Recorded start-of-month values, by YYYY-MM. */
  snapshots: Record<string, number>;
  /** Net deposits (− withdrawals) by YYYY-MM. */
  deposits: Record<string, number>;
  /** Option income + dividends by YYYY-MM. */
  income: Record<string, number>;
}

export interface RoiLine {
  id: string;
  name: string;
  income: number;
  capital: number;
  roi: number | null;
  estimated: boolean;
}

export interface RoiMonth {
  roi: number | null;
  income: number;
  capital: number;
  estimated: boolean;
  accounts: RoiLine[];
}

/**
 * Value going into `ym`: the recorded snapshot if there is one, else the
 * nearest later snapshot (or today's value) minus deposits made in between.
 * Market moves in between are unknown, so the estimate is flagged.
 */
export function startValue(a: RoiAccount, ym: string, current: string): { value: number; estimated: boolean } {
  if (a.snapshots[ym] != null) return { value: a.snapshots[ym], estimated: false };
  // Deposits from `ym` up to the anchor: before a later snapshot, or through today.
  const later = Object.keys(a.snapshots).filter((m) => m > ym).sort()[0];
  const inWindow = (m: string) => m >= ym && (later ? m < later : m <= current);
  const depositsSince = Object.entries(a.deposits).reduce((t, [m, amt]) => (inWindow(m) ? t + amt : t), 0);
  return { value: (later ? a.snapshots[later] : a.valueNow) - depositsSince, estimated: true };
}

export function roiForMonth(accounts: RoiAccount[], ym: string, current: string): RoiMonth {
  const lines = accounts.map<RoiLine>((a) => {
    const { value, estimated } = startValue(a, ym, current);
    const income = a.income[ym] ?? 0;
    return { id: a.id, name: a.name, income, capital: value, roi: value > 0 ? income / value : null, estimated };
  });
  const income = lines.reduce((s, l) => s + l.income, 0);
  const capital = lines.reduce((s, l) => s + Math.max(0, l.capital), 0);
  return {
    roi: capital > 0 ? income / capital : null,
    income,
    capital,
    estimated: lines.some((l) => l.estimated),
    accounts: lines,
  };
}
