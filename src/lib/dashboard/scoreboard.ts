/**
 * The six numbers that say whether someone is winning: cash flow, net worth,
 * ROI on capital used, stock assets gained, debt reduction and interest paid.
 * Each compares the last full month with the month before it.
 */

import type { InvestingYear } from "./investing";
import type { RoiLine, RoiMonth } from "./accountRoi";
import type { DebtProgress } from "./debtReduction";

export type StatKey = "cashFlow" | "netWorth" | "roi" | "stockGained" | "debtReduction" | "interest";
export type StatFormat = "money" | "percent";

export interface Stat {
  key: StatKey;
  label: string;
  format: StatFormat;
  /** Headline value (last full month, or "now" for net worth and interest). */
  value: number | null;
  /** The comparison value it's judged against. */
  previous: number | null;
  change: number | null;
  /** true = winning, false = losing, null = not enough history. */
  winning: boolean | null;
  /** What the headline refers to, e.g. "September" or "Now". */
  period: string;
  sub: string;
  /** 12 points for the sparkline/detail chart, labeled by `seriesLabels`. */
  series: (number | null)[];
  seriesLabels: string[];
  seriesNote: string;
  estimated: boolean;
  /** Per-account lines behind the headline (ROI only). */
  breakdown?: RoiLine[];
}

export interface ScoreboardInput {
  today: string; // YYYY-MM-DD
  year: InvestingYear;
  personalMonthly: number | null; // Foundation's monthly left-over (null if not set up)
  netWorth: number;
  history: { month: string; netWorth: number; liabilities: number }[];
  /** ROI on account size for each month, from the accounts set to track ROI. */
  roiMonths: Record<string, RoiMonth>;
  debts: { balance: number; apr: number | null; payment: number }[]; // payment = principal & interest
  /** Debt paid down, from starting balances and bank readings. */
  debtProgress?: DebtProgress | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function shift(ym: string, n: number) {
  const [y, m] = ym.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}
const monthName = (ym: string) => FULL[Number(ym.slice(5, 7)) - 1];
const shortDate = (ymd: string) => `${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8, 10))}`;
const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

function judge(value: number | null, previous: number | null, higherIsBetter = true) {
  if (value == null || previous == null) return { change: null, winning: null };
  const change = value - previous;
  return { change, winning: higherIsBetter ? change >= 0 : change <= 0 };
}

/** One month of interest and principal across all debts, then balances roll forward. */
function debtMonth(debts: { balance: number; apr: number | null; payment: number }[]) {
  let interest = 0;
  let principal = 0;
  const next = debts.map((d) => {
    const i = d.balance * ((d.apr ?? 0) / 100 / 12);
    const p = Math.max(0, Math.min(d.balance, d.payment - i));
    interest += i;
    principal += p;
    return { ...d, balance: d.balance - p };
  });
  return { interest, principal, next };
}

export function scoreboard(input: ScoreboardInput): { stats: Stat[]; winning: number; scored: number } {
  const current = input.today.slice(0, 7);
  const ref = shift(current, -1); // last full month
  const prior = shift(current, -2);
  const yearMonths = input.year.months;
  const byMonth = new Map(yearMonths.map((m) => [m.month, m]));
  const income = (ym: string) => (byMonth.get(ym) && !byMonth.get(ym)!.projected ? byMonth.get(ym)!.total : null);
  const labels12 = yearMonths.map((m) => MONTHS[Number(m.month.slice(5, 7)) - 1]);
  const isPast = (ym: string) => ym <= current;
  const personal = input.personalMonthly ?? 0;

  // 1. Cash flow (personal left-over + investment income)
  const cf = (ym: string) => (income(ym) == null ? null : personal + income(ym)!);
  // Winning means money left over (positive cash flow), whatever last month was.
  const cfValue = cf(ref);
  const cfJ = { change: judge(cfValue, cf(prior)).change, winning: cfValue == null ? null : cfValue > 0 };
  const cashFlow: Stat = {
    key: "cashFlow",
    label: "Cash flow",
    format: "money",
    value: cf(ref),
    previous: cf(prior),
    ...cfJ,
    period: monthName(ref),
    sub: `${input.personalMonthly != null ? `${usd(personal)} personal + ` : ""}${usd(income(ref) ?? 0)} investing · ${monthName(current)} so far ${usd(income(current) ?? 0)} investing`,
    series: yearMonths.map((m) => (isPast(m.month) ? cf(m.month) : null)),
    seriesLabels: labels12,
    seriesNote: "Personal left-over each month plus option income and dividends.",
    estimated: false,
  };

  // 2. Net worth (now vs end of last month)
  const hist = new Map(input.history.map((h) => [h.month, h]));
  const nwPrev = hist.get(ref)?.netWorth ?? null;
  const nwJ = judge(input.netWorth, nwPrev);
  const netWorth: Stat = {
    key: "netWorth",
    label: "Net worth",
    format: "money",
    value: input.netWorth,
    previous: nwPrev,
    ...nwJ,
    period: "Now",
    sub: nwPrev != null ? `vs ${usd(nwPrev)} at the end of ${monthName(ref)}` : "Tracked monthly from here",
    series: yearMonths.map((m) => (m.month === current ? input.netWorth : hist.get(m.month)?.netWorth ?? null)),
    seriesLabels: labels12,
    seriesNote: "Assets minus debts, saved once a month.",
    estimated: false,
  };

  // 3. ROI on account size (tracked accounts)
  const roiFor = (ym: string) => input.roiMonths[ym] ?? null;
  const rRef = roiFor(ref);
  const rPrior = roiFor(prior);
  const tracked = rRef?.accounts.length ?? 0;
  const roi: Stat = {
    key: "roi",
    label: "ROI on account value",
    format: "percent",
    value: rRef?.roi ?? null,
    previous: rPrior?.roi ?? null,
    ...judge(rRef?.roi ?? null, rPrior?.roi ?? null),
    period: monthName(ref),
    sub:
      rRef?.roi != null
        ? `${usd(rRef.income)} on ${usd(rRef.capital)} across ${tracked} account${tracked === 1 ? "" : "s"} · ≈ ${pct(rRef.roi * 12)} a year`
        : tracked
          ? "No account value recorded for that month"
          : "Turn on ROI tracking for an investment account",
    series: yearMonths.map((m) => (isPast(m.month) ? roiFor(m.month)?.roi ?? null : null)),
    seriesLabels: labels12,
    seriesNote: "Option income and dividends ÷ account value going into the month.",
    estimated: rRef?.estimated ?? false,
    breakdown: rRef?.accounts,
  };

  // 4. Stock assets gained (cost of shares added)
  const sharesCost = (ym: string) => byMonth.get(ym)?.shares.cost ?? 0;
  const refSymbols = byMonth.get(ref)?.shares.symbols ?? [];
  const stockGained: Stat = {
    key: "stockGained",
    label: "Stock assets gained",
    format: "money",
    value: sharesCost(ref),
    previous: sharesCost(prior),
    // No purchases in either month is neutral, not a win.
    ...(sharesCost(ref) === 0 && sharesCost(prior) === 0 ? { change: 0, winning: null } : judge(sharesCost(ref), sharesCost(prior))),
    period: monthName(ref),
    sub: refSymbols.length
      ? `${refSymbols.map((s) => `+${s.shares} ${s.symbol}`).join(", ")} · ${usd(input.year.shares.cost)} this year`
      : `${usd(input.year.shares.cost)} added this year`,
    series: yearMonths.map((m) => (isPast(m.month) ? m.shares.cost : null)),
    seriesLabels: labels12,
    seriesNote: "Cost of new shares bought each month (including assignments).",
    estimated: false,
  };

  // 5. Debt reduction: from the starting balances and bank readings when there are any,
  //    else month-end liabilities, else the principal scheduled payments retire.
  const p = input.debtProgress;
  let debtReduction: Stat;
  if (p?.since && input.debts.length) {
    const refVal = p.months[ref] ?? null;
    const byMonth = refVal != null;
    const value = byMonth ? refVal : p.sinceStart;
    const sinceLabel = shortDate(p.since);
    debtReduction = {
      key: "debtReduction",
      label: "Debt reduction",
      format: "money",
      value,
      previous: byMonth ? (p.months[prior] ?? null) : null,
      change: byMonth && p.months[prior] != null ? refVal - p.months[prior] : null,
      // Winning means debt went down.
      winning: value > 0,
      period: byMonth ? monthName(ref) : `Since ${sinceLabel}`,
      sub: `${usd(p.startTotal)} on ${sinceLabel} → ${usd(p.nowTotal)} now` + (byMonth ? ` · ${usd(p.sinceStart)} paid down so far` : ""),
      series: yearMonths.map((m) => p.months[m.month] ?? null),
      seriesLabels: labels12,
      seriesNote: "How much total debt went down each month, from your starting balances and bank balances.",
      estimated: p.estimated,
    };
  } else {
    const liab = (ym: string) => hist.get(ym)?.liabilities ?? null;
    const reduction = (ym: string) => {
      const before = liab(shift(ym, -1));
      const after = ym === current ? null : liab(ym);
      return before != null && after != null ? before - after : null;
    };
    const scheduled = debtMonth(input.debts).principal;
    const redRef = reduction(ref);
    const redPrior = reduction(prior);
    const usingSchedule = redRef == null;
    const debtValue = redRef ?? (input.debts.length ? scheduled : null);
    debtReduction = {
      key: "debtReduction",
      label: "Debt reduction",
      format: "money",
      value: debtValue,
      previous: redPrior,
      ...(usingSchedule ? { change: null, winning: debtValue != null ? debtValue > 0 : null } : judge(redRef, redPrior)),
      period: usingSchedule ? "Per month" : monthName(ref),
      sub: usingSchedule
        ? input.debts.length
          ? "Principal your current payments retire each month"
          : "No debt to pay down"
        : `Debt fell ${usd(redRef!)} in ${monthName(ref)}`,
      series: yearMonths.map((m) => reduction(m.month)),
      seriesLabels: labels12,
      seriesNote: "How much total debt went down each month.",
      estimated: usingSchedule,
    };
  }

  // 6. Interest paid to lenders (this month vs last month's balances)
  const now = debtMonth(input.debts);
  const lastMonthDebts = input.debts.map((d) => {
    // Roll each balance back one payment to estimate last month's interest.
    const r = (d.apr ?? 0) / 100 / 12;
    return { ...d, balance: r > 0 ? (d.balance + d.payment) / (1 + r) : d.balance + d.payment };
  });
  const last = debtMonth(lastMonthDebts);
  const forward: number[] = [];
  let roll = input.debts;
  for (let i = 0; i < 12; i++) {
    const m = debtMonth(roll);
    forward.push(Math.round(m.interest));
    roll = m.next;
  }
  const interest: Stat = {
    key: "interest",
    label: "Interest paid to lenders",
    format: "money",
    value: input.debts.length ? now.interest : 0,
    previous: input.debts.length ? last.interest : null,
    ...judge(input.debts.length ? now.interest : null, input.debts.length ? last.interest : null, false),
    period: "This month",
    sub: input.debts.length ? `≈ ${usd(forward.reduce((a, b) => a + b, 0))} over the next 12 months at current payments` : "No interest-bearing debt",
    series: forward,
    seriesLabels: Array.from({ length: 12 }, (_, i) => MONTHS[(Number(current.slice(5, 7)) - 1 + i) % 12]),
    seriesNote: "Interest you'll pay each month for the next year at your current payments.",
    estimated: true,
  };

  const stats = [cashFlow, netWorth, roi, stockGained, debtReduction, interest];
  const scored = stats.filter((s) => s.winning != null).length;
  return { stats, winning: stats.filter((s) => s.winning).length, scored };
}
