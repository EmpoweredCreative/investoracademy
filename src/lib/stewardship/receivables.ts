/**
 * Invoices are expectations, deposits are cash. A paid invoice and its bank deposit
 * count once: the deposit is the actual, the invoice only contributes its unpaid
 * remainder to the forecast. An overdue invoice is still only expected, never cash.
 */
import type { Minor } from "./money";
import { dayDiff, type Ymd } from "./months";

export interface Invoice {
  id: string;
  number?: string | null;
  customer?: string | null;
  issuedOn?: Ymd | null;
  dueOn?: Ymd | null;
  total: Minor;
  status: string;
  /** YYYY-MM of the recurring occurrence this invoice replaces */
  supersedes?: string | null;
}

export interface Deposit {
  id: string;
  date: Ymd;
  amount: Minor;
  counterparty?: string | null;
  description?: string;
  invoiceId?: string | null;
  pending?: boolean;
  excluded?: boolean;
}

export interface InvoiceState {
  invoiceId: string;
  /** Matched, posted deposits. This is the actual. */
  received: Minor;
  /** What's still expected (0 when void or fully paid). */
  outstanding: Minor;
  overdue: boolean;
  /** Deposits beyond the invoice total (needs review). */
  overpaid: Minor;
}

export function invoiceState(inv: Invoice, deposits: Deposit[], asOf: Ymd): InvoiceState {
  const received = deposits
    .filter((d) => d.invoiceId === inv.id && !d.pending && !d.excluded && d.amount > 0)
    .reduce((s, d) => s + d.amount, 0);
  const voided = inv.status === "void" || inv.status === "draft";
  const outstanding = voided ? 0 : Math.max(0, inv.total - received);
  return {
    invoiceId: inv.id,
    received,
    outstanding,
    overdue: outstanding > 0 && !!inv.dueOn && inv.dueOn < asOf,
    overpaid: Math.max(0, received - inv.total),
  };
}

const norm = (s: string | null | undefined) =>
  (s ?? "")
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|co|corp|company|the)\b/g, "")
    .replace(/[^a-z0-9]/g, "");

export interface MatchSuggestion {
  invoiceId: string;
  depositId: string;
  amount: Minor;
  /** 0–1. Only exact name + amount within the open balance score high; everything is reviewable. */
  confidence: number;
  reasons: string[];
}

/**
 * Probable invoice ↔ deposit matches. Never auto-confirmed: the user reviews them.
 * A deposit can partially pay an invoice; a deposit already matched is skipped.
 */
export function suggestMatches(invoices: Invoice[], deposits: Deposit[], asOf: Ymd): MatchSuggestion[] {
  const out: MatchSuggestion[] = [];
  const open = invoices
    .map((inv) => ({ inv, state: invoiceState(inv, deposits, asOf) }))
    .filter((x) => x.state.outstanding > 0);
  for (const d of deposits) {
    if (d.invoiceId || d.pending || d.excluded || d.amount <= 0) continue;
    let best: MatchSuggestion | null = null;
    for (const { inv, state } of open) {
      if (d.amount > state.outstanding) continue;
      if (inv.issuedOn && d.date < inv.issuedOn) continue;
      const reasons: string[] = [];
      let score = 0;
      const who = norm(inv.customer);
      const payer = norm(`${d.counterparty ?? ""} ${d.description ?? ""}`);
      if (who && payer.includes(who)) {
        score += 0.5;
        reasons.push("Payer name matches the customer");
      }
      if (inv.number && norm(d.description).includes(norm(inv.number))) {
        score += 0.3;
        reasons.push(`Description mentions invoice ${inv.number}`);
      }
      if (d.amount === state.outstanding) {
        score += 0.3;
        reasons.push("Amount equals the open balance");
      } else {
        score += 0.1;
        reasons.push("Partial payment of the open balance");
      }
      if (inv.dueOn && Math.abs(dayDiff(inv.dueOn, d.date)) <= 10) {
        score += 0.1;
        reasons.push("Arrived near the due date");
      }
      if (score >= 0.4 && (!best || score > best.confidence)) {
        best = { invoiceId: inv.id, depositId: d.id, amount: d.amount, confidence: Math.min(1, score), reasons };
      }
    }
    if (best) out.push(best);
  }
  return out;
}
