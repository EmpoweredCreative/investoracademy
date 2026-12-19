import { randomBytes } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { makeUser, resetDb } from "@/test/db";
import { assignSource, confirmMatch, connectProvider, disconnectProvider, syncBudget } from "../connections";
import { createBudget, loadBudget } from "../service";
import { invoiceState, suggestMatches } from "../receivables";

/**
 * Fixture-only provider tests. Responses mirror the documented shapes; no network is used.
 * These do NOT verify live provider behavior.
 */
type Route = (url: URL) => unknown;
function fakeFetch(routes: Record<string, Route>, calls: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${url.pathname}${url.search}`);
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== "Bearer good-token-123") return new Response("{}", { status: 401 });
    const key = Object.keys(routes).find((k) => url.pathname.endsWith(k));
    if (!key) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(routes[key](url)), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

let mercuryTxns: Record<string, unknown>[] = [];
let tillageInvoices: Record<string, unknown>[] = [];
const routes: Record<string, Route> = {
  "/api/v1/accounts": () => ({ accounts: [{ id: "acc-1", name: "Mercury Checking", status: "active", kind: "checking", currentBalance: 18450, availableBalance: 18450 }, { id: "acc-2", name: "Treasury", status: "active", kind: "treasury", currentBalance: 50000 }] }),
  "/api/v1/account/acc-1/transactions": () => ({ total: mercuryTxns.length, transactions: mercuryTxns }),
  "/api/v1/invoices": () => ({ data: tillageInvoices, has_more: false, next_cursor: null }),
};

describe("Mercury + Tillage (fixtures), acceptance case 4", () => {
  beforeAll(() => {
    process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  });
  beforeEach(async () => {
    await resetDb();
    mercuryTxns = [];
    tillageInvoices = [];
  });

  it("rejects a bad key with a plain message and stores nothing", async () => {
    const u = await makeUser();
    await expect(connectProvider(u.id, "mercury", "wrong-token-000", fakeFetch(routes))).rejects.toThrow(/rejected this key/);
    expect(await prisma.stewardshipConnection.count()).toBe(0);
  });

  it("reports connections as unavailable without an encryption key", async () => {
    const u = await makeUser();
    const saved = process.env.TOKEN_ENCRYPTION_KEY;
    delete process.env.TOKEN_ENCRYPTION_KEY;
    await expect(connectProvider(u.id, "mercury", "good-token-123", fakeFetch(routes))).rejects.toMatchObject({ status: 503 });
    process.env.TOKEN_ENCRYPTION_KEY = saved;
  });

  it("includes only assigned accounts, counts a paid invoice once, and tracks the open balance", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "BUSINESS", name: "Studio", startMonth: "2027-03", start: "blank" });
    const calls: string[] = [];
    const f = fakeFetch(routes, calls);
    const { sources } = await connectProvider(u.id, "mercury", "good-token-123", f);
    expect(sources.map((s) => s.externalId)).toEqual(["acc-1", "acc-2"]);
    await connectProvider(u.id, "tillage", "good-token-123", f);
    // The token is stored encrypted, never in plain text.
    const stored = await prisma.stewardshipConnection.findFirstOrThrow({ where: { provider: "mercury" } });
    expect(stored.credentialEnc).not.toContain("good-token-123");

    await assignSource(u.id, b.id, "mercury", "acc-1", "Mercury Checking", "2027-03-01");
    await assignSource(u.id, b.id, "tillage", "team", "Studio team", "2027-03-01");

    tillageInvoices = [{ id: "inv_1", number: "1042", client: { company: "Acme LLC" }, issue_date: "2027-03-01", due_date: "2027-03-31", total: "1000.00", amount_paid: "0", payment_status: "unpaid" }];
    mercuryTxns = [
      { id: "m1", amount: 400, postedAt: "2027-03-10T15:00:00Z", status: "sent", counterpartyName: "ACME LLC", kind: "incomingDomesticWire" },
      { id: "m2", amount: -59.5, createdAt: "2027-03-11T10:00:00Z", postedAt: null, status: "pending", counterpartyName: "Figma", kind: "debitCardTransaction" },
    ];
    let r = await syncBudget(u.id, b.id, f);
    expect(r).toMatchObject({ added: 2, invoices: 1, errors: [] });
    expect(calls.some((c) => c.includes("acc-2"))).toBe(false); // unassigned account never read

    let data = await loadBudget(u.id, b.id);
    const inv = data.invoices[0];
    const deposit = data.transactions.find((t) => t.amount === 40000)!;
    const suggestions = suggestMatches(data.invoices, data.transactions.map((t) => ({ ...t, invoiceId: t.invoiceId })), "2027-03-15");
    expect(suggestions[0]).toMatchObject({ invoiceId: inv.id, depositId: deposit.id });
    await confirmMatch(u.id, b.id, inv.id, deposit.id);

    data = await loadBudget(u.id, b.id);
    let state = invoiceState(data.invoices[0], data.transactions, "2027-03-15");
    expect(state).toMatchObject({ received: 40000, outstanding: 60000 });

    // Second payment posts; the pending card charge posts too; a sync re-reads the overlap without duplicating.
    mercuryTxns = [
      mercuryTxns[0],
      { ...mercuryTxns[1], status: "sent", postedAt: "2027-03-12T10:00:00Z" },
      { id: "m3", amount: 600, postedAt: "2027-03-28T15:00:00Z", status: "sent", counterpartyName: "Acme", kind: "incomingDomesticWire" },
    ];
    r = await syncBudget(u.id, b.id, f);
    expect(r).toMatchObject({ added: 1, updated: 2 });
    data = await loadBudget(u.id, b.id);
    expect(data.transactions).toHaveLength(3);
    expect(data.transactions.find((t) => t.amount === -5950)!.pending).toBe(false);
    const second = data.transactions.find((t) => t.amount === 60000)!;
    await confirmMatch(u.id, b.id, data.invoices[0].id, second.id);
    data = await loadBudget(u.id, b.id);
    state = invoiceState(data.invoices[0], data.transactions, "2027-03-29");
    expect(state).toMatchObject({ received: 100000, outstanding: 0 });

    // A cancelled transaction disappears on the next sync; disconnecting stops access but keeps history.
    mercuryTxns = [...mercuryTxns, { id: "m4", amount: -20, postedAt: "2027-03-29T10:00:00Z", status: "pending", counterpartyName: "Cafe" }];
    await syncBudget(u.id, b.id, f);
    mercuryTxns = mercuryTxns.map((t) => (t.id === "m4" ? { ...t, status: "cancelled" } : t));
    r = await syncBudget(u.id, b.id, f);
    expect(r.removed).toBe(1);
    await disconnectProvider(u.id, "mercury");
    expect((await prisma.stewardshipConnection.findFirstOrThrow({ where: { provider: "mercury" } })).credentialEnc).toBeNull();
    expect((await loadBudget(u.id, b.id)).transactions).toHaveLength(3);
  });

  it("keeps an invoice with unreadable totals out of the numbers", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "BUSINESS", name: "Studio", startMonth: "2027-03", start: "blank" });
    const f = fakeFetch(routes);
    await connectProvider(u.id, "tillage", "good-token-123", f);
    await assignSource(u.id, b.id, "tillage", "team", "Team", "2027-03-01");
    tillageInvoices = [{ id: "inv_x", number: "77", payment_status: "unpaid", due_date: "2027-04-01" }];
    const r = await syncBudget(u.id, b.id, f);
    expect(r.unreadableInvoices).toBe(1);
    const data = await loadBudget(u.id, b.id);
    expect(data.invoices[0]).toMatchObject({ status: "unreadable", total: 0 });
  });

  it("never lets one user read another's budget data through a connection", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const b = await createBudget(owner.id, { kind: "BUSINESS", name: "Studio", startMonth: "2027-03", start: "blank" });
    await connectProvider(other.id, "mercury", "good-token-123", fakeFetch(routes));
    await expect(assignSource(other.id, b.id, "mercury", "acc-1", "x", "2027-03-01")).rejects.toMatchObject({ status: 404 });
    await expect(syncBudget(other.id, b.id, fakeFetch(routes))).rejects.toMatchObject({ status: 404 });
  });
});
