/**
 * History analysis for a starting budget: deterministic, explainable, and limited to
 * the records it was given. It classifies activity as recurring, variable, seasonal
 * or one-time and proposes a monthly amount with the evidence behind it.
 */
import type { Minor } from "./money";
import { formatMoney } from "./money";
import { formatMonth, monthList, type Ym } from "./months";
import type { LineGroup } from "./plan";

export interface HistoryTxn {
  id: string;
  date: string;
  amount: Minor;
  description: string;
  counterparty?: string | null;
  /** Existing classification (line id) or an imported category label. */
  lineId?: string | null;
  category?: string | null;
  excluded?: boolean;
  isTransfer?: boolean;
  oneTime?: boolean;
  pending?: boolean;
}

export type Pattern = "recurring" | "variable" | "annual" | "one-time";

export interface Evidence {
  key: string;
  group: LineGroup;
  name: string;
  /** Existing line this evidence belongs to, when the history was already classified. */
  lineId: string | null;
  pattern: Pattern;
  /** Average per month over the period (all activity). */
  historicalAvg: Minor;
  /** Proposed monthly plan (recurring part; one-time spikes excluded). */
  suggested: Minor;
  monthsSeen: number;
  monthsInPeriod: number;
  period: { from: Ym; to: Ym };
  reason: string;
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/#?\d{3,}/g, "")
    .replace(/\b(pos|debit|ach|purchase|payment|card|online|recurring|autopay)\b/g, "")
    .replace(/[^a-z& ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 3)
    .join(" ");

const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * A stable key for "who this was paid to or from", used to group activity and to file
 * future transactions from the same payee the way earlier ones were filed.
 */
export function payeeKey(t: { counterparty?: string | null; description: string }): string {
  return normalize(t.counterparty || t.description) || normalize(t.description) || "other";
}

/** A readable payee name: no long digit runs (card or reference numbers), at most 60 characters. */
export function payeeLabel(t: { counterparty?: string | null; description: string }): string {
  const raw = (t.counterparty || t.description).replace(/#?\d{4,}/g, "").replace(/\s+/g, " ").trim();
  return (raw || "Unnamed payee").slice(0, 60);
}

/**
 * Build evidence per classified line, or per payee for unclassified activity.
 * Transfers, excluded and pending records are left out; one-time records count in the
 * historical average but not in the suggestion.
 */
export function analyzeHistory(
  txns: HistoryTxn[],
  period: { from: Ym; to: Ym },
  lineGroups: Record<string, { group: LineGroup; name: string }> = {},
  currency = "USD"
): Evidence[] {
  const months = monthList(period.from, period.to);
  const n = months.length;
  const buckets = new Map<string, { group: LineGroup; name: string; lineId: string | null; byMonth: Map<Ym, Minor>; oneTime: Minor; count: number }>();
  for (const t of txns) {
    if (t.excluded || t.isTransfer || t.pending) continue;
    const m = t.date.slice(0, 7);
    if (m < period.from || m > period.to) continue;
    let key: string;
    let group: LineGroup;
    let name: string;
    let lineId: string | null = null;
    if (t.lineId && lineGroups[t.lineId]) {
      key = `line:${t.lineId}`;
      group = lineGroups[t.lineId].group;
      name = lineGroups[t.lineId].name;
      lineId = t.lineId;
    } else {
      const label = t.category?.trim() || normalize(t.counterparty || t.description) || "Other";
      group = t.amount > 0 ? "INCOME" : "EXPENSE";
      key = `hist:${group}:${label.toLowerCase()}`;
      name = titleCase(label);
    }
    const b = buckets.get(key) ?? { group, name, lineId, byMonth: new Map(), oneTime: 0, count: 0 };
    const amt = group === "INCOME" ? t.amount : -t.amount;
    if (t.oneTime) b.oneTime += amt;
    else b.byMonth.set(m, (b.byMonth.get(m) ?? 0) + amt);
    b.count++;
    buckets.set(key, b);
  }

  const out: Evidence[] = [];
  for (const [key, b] of buckets) {
    const values = months.map((m) => b.byMonth.get(m) ?? 0);
    const seen = values.filter((v) => v !== 0).length;
    const total = values.reduce((a, v) => a + v, 0) + b.oneTime;
    const historicalAvg = Math.round(total / n);
    const nonzero = values.filter((v) => v !== 0);
    let pattern: Pattern;
    let suggested: Minor;
    const span = `${formatMonth(period.from, "short")} – ${formatMonth(period.to, "short")}`;
    if (seen === 0) {
      pattern = "one-time";
      suggested = 0;
    } else if (seen === 1 && n >= 6) {
      // Once in a long window: annual if it looks like a bill, else one-time.
      const only = nonzero[0];
      pattern = /insur|regist|renew|annual|tax|license|domain|membership/i.test(b.name) ? "annual" : "one-time";
      suggested = pattern === "annual" ? Math.round(only / 12) : 0;
    } else {
      const sorted = [...nonzero].sort((a, c) => a - c);
      const median = sorted[Math.floor(sorted.length / 2)];
      const spread = sorted.length > 1 ? (sorted[sorted.length - 1] - sorted[0]) / Math.max(1, Math.abs(median)) : 0;
      pattern = seen >= Math.ceil(n * 0.66) && spread <= 0.15 ? "recurring" : "variable";
      // Recurring: the typical month. Variable: the average across all months.
      suggested = pattern === "recurring" ? median : Math.round(values.reduce((a, v) => a + v, 0) / n);
    }
    const fmt = (v: Minor) => formatMoney(v, { currency, cents: false });
    const reasons: Record<Pattern, string> = {
      recurring: `Seen in ${seen} of ${n} months at about ${fmt(suggested)} each (${span}).`,
      variable: `Seen in ${seen} of ${n} months, varying; the suggestion is the ${n}-month average of ${fmt(suggested)}.`,
      annual: `One ${fmt(nonzero[0] ?? 0)} payment in ${n} months, likely yearly; set aside ${fmt(suggested)} a month.`,
      "one-time": `Only one-time activity in ${n} months, so nothing is suggested going forward.`,
    };
    const oneTimeNote = b.oneTime ? ` ${fmt(b.oneTime)} marked one-time is left out.` : "";
    out.push({
      key,
      group: b.group,
      name: b.name,
      lineId: b.lineId,
      pattern,
      historicalAvg,
      suggested,
      monthsSeen: seen,
      monthsInPeriod: n,
      period,
      reason: reasons[pattern] + oneTimeNote,
    });
  }
  return out.sort((a, b) => (a.group === b.group ? b.historicalAvg - a.historicalAvg : a.group < b.group ? -1 : 1));
}
