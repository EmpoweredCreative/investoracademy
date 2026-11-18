/**
 * SimpleFIN Bridge client (https://www.simplefin.org/protocol.html).
 *
 * The user's setup token is a base64-encoded claim URL. Claiming it (one POST)
 * returns an Access URL with Basic Auth credentials embedded; that URL is the
 * read-only key to their bank data and is stored encrypted. Only simplefin.org
 * hosts are ever contacted, so a crafted token can't point the server elsewhere.
 */

export class SimplefinError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
    this.name = "SimplefinError";
  }
}

const TIMEOUT_MS = 60_000; // Bridge can be slow while it refreshes banks

/** Only SimpleFIN's own servers, over HTTPS. */
export function assertSimplefinUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SimplefinError("That isn't a SimpleFIN setup token. Copy the whole token from SimpleFIN Bridge and paste it again.");
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || !(host === "simplefin.org" || host.endsWith(".simplefin.org"))) {
    throw new SimplefinError("That token doesn't point to SimpleFIN Bridge, so it wasn't used.");
  }
  return url;
}

/** Decode a setup token into its claim URL (validated). */
export function decodeSetupToken(token: string): URL {
  const compact = token.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=_-]{20,2000}$/.test(compact)) {
    throw new SimplefinError("That isn't a SimpleFIN setup token. Copy the whole token from SimpleFIN Bridge and paste it again.");
  }
  const decoded = Buffer.from(compact, "base64").toString("utf8").trim();
  return assertSimplefinUrl(decoded);
}

async function timedFetch(url: string, init: RequestInit) {
  try {
    return await fetch(url, { ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new SimplefinError(timeout ? "SimpleFIN took too long to respond. Try again in a minute." : "Couldn't reach SimpleFIN. Check your connection and try again.");
  }
}

/** Exchange a one-time setup token for the Access URL. */
export async function claimSetupToken(token: string): Promise<string> {
  const claimUrl = decodeSetupToken(token);
  const res = await timedFetch(claimUrl.toString(), { method: "POST", headers: { "Content-Length": "0" } });
  if (res.status === 403) {
    throw new SimplefinError(
      "SimpleFIN says this token was already used or doesn't exist. If you didn't use it yourself, disable it in SimpleFIN Bridge. Then create a new token and paste that.",
      403
    );
  }
  if (!res.ok) throw new SimplefinError(`SimpleFIN couldn't claim the token (error ${res.status}). Create a new token and try again.`, res.status);
  const accessUrl = (await res.text()).trim();
  assertSimplefinUrl(accessUrl);
  if (!new URL(accessUrl).username) throw new SimplefinError("SimpleFIN returned an unexpected response. Create a new token and try again.");
  return accessUrl;
}

// ─── Account data ────────────────────────────────────────────

export interface SimplefinTransaction {
  id: string;
  posted: number; // unix seconds, 0 if pending
  amount: string; // positive = money into the account (a payment, for a loan)
  description: string;
  transacted_at?: number;
  pending?: boolean;
}

export interface SimplefinAccount {
  id: string;
  name: string;
  currency?: string;
  balance: string;
  "available-balance"?: string;
  "balance-date": number;
  transactions?: SimplefinTransaction[];
  /** Protocol v1 */
  org?: { name?: string; domain?: string; "sfin-url"?: string };
  /** Protocol v2 */
  conn_id?: string;
}

export interface SimplefinAccountSet {
  accounts: SimplefinAccount[];
  connections?: { conn_id: string; name?: string; org_name?: string }[];
  errors?: string[];
  errlist?: { code: string; msg: string; conn_id?: string; account_id?: string }[];
}

/** Institution name for an account, from either protocol version. */
export function institutionOf(account: SimplefinAccount, set: SimplefinAccountSet): string | null {
  if (account.org?.name) return account.org.name;
  const conn = set.connections?.find((c) => c.conn_id === account.conn_id);
  return conn?.org_name ?? conn?.name ?? null;
}

/** Problems SimpleFIN reported (e.g. a bank needs you to sign in again), as plain messages. */
export function reportedErrors(set: SimplefinAccountSet): string[] {
  const list = set.errlist?.length ? set.errlist.map((e) => e.msg) : (set.errors ?? []);
  return [...new Set(list.map((m) => m.trim()).filter(Boolean))];
}

/** Pull balances and transactions since `start` (unix seconds). */
export async function fetchAccounts(accessUrl: string, start: number): Promise<SimplefinAccountSet> {
  const url = assertSimplefinUrl(accessUrl);
  // fetch() refuses URLs with credentials in them: move them into the header.
  const basic = Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString("base64");
  url.username = "";
  url.password = "";
  const endpoint = new URL(url.toString().replace(/\/$/, "") + "/accounts");
  endpoint.searchParams.set("start-date", String(Math.floor(start)));

  const res = await timedFetch(endpoint.toString(), { headers: { Authorization: `Basic ${basic}`, Accept: "application/json" } });
  if (res.status === 403) throw new SimplefinError("SimpleFIN access was revoked or is no longer valid. Disconnect, then connect again with a new setup token.", 403);
  if (res.status === 402) throw new SimplefinError("Your SimpleFIN Bridge subscription needs attention (payment required).", 402);
  if (!res.ok) throw new SimplefinError(`SimpleFIN returned error ${res.status}. It will try again on the next sync.`, res.status);
  const body = (await res.json()) as SimplefinAccountSet;
  if (!body || !Array.isArray(body.accounts)) throw new SimplefinError("SimpleFIN returned an unexpected response.");
  return body;
}
