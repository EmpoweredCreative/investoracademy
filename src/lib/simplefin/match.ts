/**
 * Pairing bank accounts with Foundation debts. Pure functions so they can be tested.
 *
 * 1. Institution match: every meaningful word of the debt's lender appears in the
 *    bank's institution or account name ("Members 1st Federal Credit Union" ↔ "Members 1st FCU (PA)").
 *    If one lender has several loan accounts, the debt type ("auto", "mortgage"…) and
 *    the closest balance break the tie.
 * 2. Balance match: a debt with no institution match pairs with the only unclaimed loan
 *    account whose balance is within 5% of the debt's ("Van" ↔ a Truist auto loan).
 * Anything ambiguous is left for the user to pick.
 */

export interface MatchDebt {
  id: string;
  lender: string;
  type: string;
  /** Current (estimated) balance. */
  balance: number;
}

export interface MatchAccount {
  id: string;
  institution: string | null;
  name: string;
  balance: number; // as the bank reports it
}

const STOP = new Set([
  "the", "of", "and", "bank", "banks", "na", "n", "a", "inc", "llc", "co", "company", "corp",
  "federal", "credit", "union", "fcu", "cu", "us", "usa", "financial", "services", "group",
]);

export function words(s: string | null | undefined): string[] {
  return (s ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w));
}

const LOAN_WORDS = /\b(loan|mortgage|heloc|equity|line|credit|card|visa|mastercard|amex|auto|vehicle|car|lease|student|personal)\b/i;

/** Looks like money owed: negative balance, or a loan/card by name. */
export function isLiability(a: MatchAccount): boolean {
  return a.balance < 0 || LOAN_WORDS.test(a.name);
}

const TYPE_WORDS: Record<string, RegExp> = {
  MORTGAGE: /\b(mortgage|home loan|escrow)\b/i,
  HELOC: /\b(heloc|equity|line of credit|loc)\b/i,
  AUTO: /\b(auto|vehicle|car|truck|van|rv)\b/i,
  CREDIT_CARD: /\b(card|visa|mastercard|amex|credit card|rewards)\b/i,
  STUDENT: /\b(student|education)\b/i,
  PERSONAL: /\b(personal|signature|installment)\b/i,
};

/** The debt type an account or line name points to ("Truck loan" → AUTO), or null. */
export function typeFromName(name: string): string | null {
  for (const [type, re] of Object.entries(TYPE_WORDS)) if (re.test(name)) return type;
  return null;
}

const owed = (a: MatchAccount) => Math.abs(a.balance);
const closeness = (d: MatchDebt, a: MatchAccount) => Math.abs(owed(a) - d.balance) / Math.max(1, d.balance);

function lenderMatches(d: MatchDebt, a: MatchAccount): boolean {
  const need = words(d.lender);
  if (need.length === 0) return false;
  const have = new Set([...words(a.institution), ...words(a.name)]);
  return need.every((w) => have.has(w));
}

/** Pick one account from candidates for a debt, or null if it's a toss-up. */
function pick(d: MatchDebt, candidates: MatchAccount[]): MatchAccount | null {
  if (candidates.length <= 1) return candidates[0] ?? null;
  const typeRe = TYPE_WORDS[d.type];
  const typed = typeRe ? candidates.filter((a) => typeRe.test(a.name)) : [];
  if (typed.length === 1) return typed[0];
  const pool = typed.length > 1 ? typed : candidates;
  const ranked = [...pool].sort((x, y) => closeness(d, x) - closeness(d, y));
  // Clear winner: within 25% of the debt and well ahead of the next closest.
  if (closeness(d, ranked[0]) <= 0.25 && closeness(d, ranked[1]) - closeness(d, ranked[0]) > 0.1) return ranked[0];
  return null;
}

/** Proposed links, account id → debt id. Only unlinked debts and accounts are passed in. */
export function proposeLinks(debts: MatchDebt[], accounts: MatchAccount[]): Map<string, string> {
  const loans = accounts.filter(isLiability);
  const links = new Map<string, string>();
  const claimed = new Set<string>();

  // Pass 1: by institution
  const unmatched: MatchDebt[] = [];
  for (const d of debts) {
    const hit = pick(d, loans.filter((a) => !claimed.has(a.id) && lenderMatches(d, a)));
    if (hit) {
      links.set(hit.id, d.id);
      claimed.add(hit.id);
    } else unmatched.push(d);
  }

  // Pass 2: by balance, only when exactly one account is that close
  for (const d of unmatched) {
    if (d.balance <= 0) continue;
    const near = loans.filter((a) => !claimed.has(a.id) && closeness(d, a) <= 0.05);
    if (near.length !== 1) continue;
    // ...and that account isn't an equally good fit for another unmatched debt
    const rivals = unmatched.filter((o) => o.id !== d.id && closeness(o, near[0]) <= 0.05);
    if (rivals.length) continue;
    links.set(near[0].id, d.id);
    claimed.add(near[0].id);
  }
  return links;
}

/** Amount owed on a linked account. Lenders report loans as negative or positive; either means owed. */
export const owedOn = (reportedBalance: number) => Math.round(Math.abs(reportedBalance) * 100) / 100;
