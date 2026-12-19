/**
 * Read-only data providers for budgets. Each adapter is small and explicit about what
 * it reads; anything the provider's documentation doesn't confirm is marked
 * `unverified` and shown to the person before it affects their numbers.
 *
 * Verified against provider docs (December 2026):
 *  - Mercury: https://docs.mercury.com/reference — read-only API tokens (no IP allowlist),
 *    GET /api/v1/accounts, GET /api/v1/account/{id}/transactions (start/end/offset/limit).
 *    The sign convention of `amount` is not documented.
 *  - Tillage: https://tillage.ai/docs/integrations/api-and-webhooks — team API keys
 *    (tk_live_…) with invoices:read, GET /api/v1/invoices (cursor pagination). Invoice
 *    amount fields and recurring schedules are not documented for the REST API.
 * Neither adapter calls an endpoint that isn't documented.
 */
import { parseMinor, type Minor } from "../money";

export type ProviderId = "mercury" | "tillage";

export interface ProviderSource {
  externalId: string;
  label: string;
  detail?: string;
  balance?: Minor | null;
  available?: Minor | null;
}

export interface ProviderTxn {
  externalId: string;
  sourceId: string;
  date: string;
  amount: Minor;
  description: string;
  counterparty: string | null;
  pending: boolean;
  /** cancelled/failed/reversed records are returned so earlier pending copies can be removed */
  void: boolean;
  isTransfer: boolean;
}

export interface ProviderInvoice {
  externalId: string;
  number: string | null;
  customer: string | null;
  issuedOn: string | null;
  dueOn: string | null;
  total: Minor | null;
  paid: Minor | null;
  status: string;
}

export class ProviderError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  contributes: string;
  reads: string[];
  sourceNoun: string;
  credentialHelp: string;
  unverified: string[];
  backgroundRefresh: string;
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  mercury: {
    id: "mercury",
    label: "Mercury",
    contributes: "Business bank balances and posted or pending transactions.",
    reads: ["Account names and balances", "Transactions: date, amount, payee, status"],
    sourceNoun: "account",
    credentialHelp:
      "In Mercury, open Settings → API Tokens → Create an API Token and choose Read Only. Read-only tokens can't move money and don't need an IP allowlist.",
    unverified: ["Mercury's docs don't state whether money out is negative. Eloway treats negative amounts as money out. Check a few transactions after the first sync before relying on totals."],
    backgroundRefresh: "Refreshes when you open the budget or press Sync. Mercury webhooks exist but aren't set up here yet.",
  },
  tillage: {
    id: "tillage",
    label: "Tillage",
    contributes: "Invoices for the selected team: amounts, due dates and payment status.",
    reads: ["Invoices: number, client, dates, status, totals and amounts paid"],
    sourceNoun: "team",
    credentialHelp:
      "In Tillage, open Team Settings → Developers → API Keys and create a key with only the invoices:read scope. Each key is locked to one team.",
    unverified: [
      "Tillage's REST docs don't list invoice amount fields. Invoices whose totals can't be read are shown for review, not counted.",
      "Recurring schedules aren't available through Tillage's REST API, so they aren't imported.",
    ],
    backgroundRefresh: "Refreshes when you open the budget or press Sync.",
  },
};

type Fetch = typeof fetch;

async function getJson(f: Fetch, url: string, token: string): Promise<unknown> {
  let res: Response;
  try {
    res = await f(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store" });
  } catch {
    throw new ProviderError("The provider couldn't be reached. Try again in a moment.", 503);
  }
  if (res.status === 401 || res.status === 403) throw new ProviderError("The provider rejected this key. Check that it's correct and still active.", 401);
  if (res.status === 429) throw new ProviderError("The provider is rate limiting requests. Try again in a minute.", 429);
  if (!res.ok) throw new ProviderError(`The provider returned an error (${res.status}).`, 502);
  return res.json();
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

// ─── Mercury ─────────────────────────────────────────────────

const MERCURY = "https://api.mercury.com/api/v1";
const MERCURY_SKIP = new Set(["cancelled", "failed", "reversed", "blocked"]);

export async function mercurySources(token: string, f: Fetch = fetch): Promise<ProviderSource[]> {
  const data = (await getJson(f, `${MERCURY}/accounts`, token)) as { accounts?: Record<string, unknown>[] };
  return (data.accounts ?? [])
    .filter((a) => a.status !== "deleted" && a.status !== "archived")
    .map((a) => ({
      externalId: String(a.id),
      label: str(a.nickname) ?? str(a.name) ?? "Mercury account",
      detail: [str(a.kind), str(a.legalBusinessName)].filter(Boolean).join(" · ") || undefined,
      balance: parseMinor(a.currentBalance),
      available: parseMinor(a.availableBalance),
    }));
}

export async function mercuryTransactions(token: string, accountId: string, since: string, f: Fetch = fetch): Promise<ProviderTxn[]> {
  const out: ProviderTxn[] = [];
  const limit = 500;
  for (let offset = 0; offset < 20_000; offset += limit) {
    const url = `${MERCURY}/account/${encodeURIComponent(accountId)}/transactions?start=${since}&limit=${limit}&offset=${offset}`;
    const data = (await getJson(f, url, token)) as { transactions?: Record<string, unknown>[]; total?: number };
    const rows = data.transactions ?? [];
    for (const t of rows) {
      const amount = parseMinor(t.amount);
      const date = day(t.postedAt) ?? day(t.createdAt);
      if (amount == null || !date) continue;
      const status = String(t.status ?? "");
      const kind = String(t.kind ?? "");
      out.push({
        externalId: String(t.id),
        sourceId: accountId,
        date,
        amount,
        description: str(t.bankDescription) ?? str(t.counterpartyName) ?? kind ?? "Mercury transaction",
        counterparty: str(t.counterpartyName),
        pending: status === "pending",
        void: MERCURY_SKIP.has(status),
        isTransfer: kind === "internalTransfer" || kind === "treasuryTransfer",
      });
    }
    if (rows.length < limit) break;
  }
  return out;
}

// ─── Tillage ─────────────────────────────────────────────────

const TILLAGE = "https://app.tillage.ai/api/v1";

/** Tillage keys are locked to one team; the "source" is that team. */
export async function tillageSources(token: string, f: Fetch = fetch): Promise<ProviderSource[]> {
  // Reading one page of invoices proves the key works and has invoices:read.
  await getJson(f, `${TILLAGE}/invoices?limit=1`, token);
  return [{ externalId: "team", label: "Team for this API key", detail: "Tillage API keys are locked to a single team." }];
}

/** Money fields aren't documented; accept explicit cents fields, else decimal amounts. */
function tillageMoney(inv: Record<string, unknown>, names: string[]): Minor | null {
  for (const n of names) {
    const cents = inv[`${n}_cents`] ?? inv[`${n}Cents`];
    if (typeof cents === "number" && Number.isInteger(cents)) return cents;
    const v = inv[n];
    if (typeof v === "number" || typeof v === "string") {
      const m = parseMinor(v);
      if (m != null) return m;
    }
    if (v && typeof v === "object" && "amount" in (v as object)) {
      const m = parseMinor((v as { amount: unknown }).amount);
      if (m != null) return m;
    }
  }
  return null;
}

export async function tillageInvoices(token: string, since: string, f: Fetch = fetch): Promise<ProviderInvoice[]> {
  const out: ProviderInvoice[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const q = new URLSearchParams({ limit: "100", updated_after: `${since}T00:00:00Z` });
    if (cursor) q.set("starting_after", cursor);
    const data = (await getJson(f, `${TILLAGE}/invoices?${q}`, token)) as { data?: Record<string, unknown>[]; has_more?: boolean; next_cursor?: string | null };
    for (const inv of data.data ?? []) {
      const client = inv.client as Record<string, unknown> | undefined;
      out.push({
        externalId: String(inv.id),
        number: str(inv.number) ?? str(inv.invoice_number),
        customer: str(client?.company) ?? str(client?.name) ?? str(inv.client_name) ?? str(inv.company),
        issuedOn: day(inv.issued_at) ?? day(inv.issue_date) ?? day(inv.created_at),
        dueOn: day(inv.due_date) ?? day(inv.due_at),
        total: tillageMoney(inv, ["total", "amount_total", "amount"]),
        paid: tillageMoney(inv, ["amount_paid", "paid"]),
        status: String(inv.payment_status ?? inv.status ?? "unknown").toLowerCase(),
      });
    }
    if (!data.has_more || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  return out;
}

export async function listSources(provider: ProviderId, token: string, f: Fetch = fetch) {
  return provider === "mercury" ? mercurySources(token, f) : tillageSources(token, f);
}
