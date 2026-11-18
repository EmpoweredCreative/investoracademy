import { prisma } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { estimatedBalance, type DebtInput } from "@/lib/foundation/calc";
import { serializeDebt } from "@/lib/foundation/store";
import { recordDebtReading } from "@/lib/foundation/debtReadings";
import { claimSetupToken, fetchAccounts, institutionOf, reportedErrors, SimplefinError } from "./client";
import { owedOn, proposeLinks } from "./match";

/**
 * Bank sync through SimpleFIN Bridge (read-only). Linked accounts become the
 * source of truth for their debt's balance; payments into a loan account are
 * recorded as DebtPayments. The Access URL is stored encrypted in ApiCredential
 * and is only ever decrypted here, server-side.
 */

export const PROVIDER = "simplefin";
const DAY = 86_400;
/** First sync looks back this far for payment history. */
const HISTORY_DAYS = 90;
/** Later syncs re-read this much overlap so late-posting payments are caught. */
const OVERLAP_DAYS = 14;
/** Background syncs run when the data is older than this (Bridge itself refreshes about daily). */
const STALE_MS = 12 * 3600_000;
/** After a failed sync, wait this long before trying again in the background. */
const RETRY_MS = 3600_000;

const credential = (userId: string) => prisma.apiCredential.findUnique({ where: { userId_provider: { userId, provider: PROVIDER } } });

const dayIn = (unixSeconds: number, timezone: string) => new Date(unixSeconds * 1000).toLocaleDateString("en-CA", { timeZone: timezone });
const asDate = (ymd: string) => new Date(ymd + "T00:00:00.000Z");

export interface SyncResult {
  accounts: number;
  linked: number;
  newlyLinked: number;
  balancesUpdated: number;
  paymentsAdded: number;
  warnings: string[];
}

/** Claim the one-time setup token, store the Access URL encrypted, then run the first sync. */
export async function connectSimplefin(userId: string, setupToken: string) {
  const accessUrl = await claimSetupToken(setupToken);
  const data = {
    secret: encryptSecret(accessUrl),
    hint: new URL(accessUrl).hostname, // nothing secret: just which Bridge server
    verifiedAt: new Date(),
    lastSyncedAt: null,
    lastError: null,
  };
  await prisma.apiCredential.upsert({
    where: { userId_provider: { userId, provider: PROVIDER } },
    create: { userId, provider: PROVIDER, ...data },
    update: data,
  });
  try {
    return await syncSimplefin(userId);
  } catch (e) {
    // The connection is saved even if the first pull fails; Settings shows the error.
    if (e instanceof SimplefinError) return null;
    throw e;
  }
}

/** Remove the stored access. Linked accounts are forgotten; imported payments stay as history. */
export async function disconnectSimplefin(userId: string) {
  await prisma.$transaction([
    prisma.bankAccount.deleteMany({ where: { userId, provider: PROVIDER } }),
    prisma.apiCredential.deleteMany({ where: { userId, provider: PROVIDER } }),
  ]);
}

const running = new Map<string, Promise<SyncResult>>();

/** Pull balances and transactions now. Concurrent calls for one user share a single run. */
export function syncSimplefin(userId: string): Promise<SyncResult> {
  const existing = running.get(userId);
  if (existing) return existing;
  const run = doSync(userId).finally(() => running.delete(userId));
  running.set(userId, run);
  return run;
}

/** Background refresh for page loads: only when connected and stale. Never throws. */
export async function maybeSyncSimplefin(userId: string): Promise<void> {
  try {
    const c = await credential(userId);
    if (!c) return;
    const now = Date.now();
    if (c.lastSyncedAt && now - c.lastSyncedAt.getTime() < STALE_MS) return;
    if (c.lastError && now - c.updatedAt.getTime() < RETRY_MS) return;
    await syncSimplefin(userId);
  } catch (e) {
    console.error("[simplefin] background sync failed:", e instanceof Error ? e.message : e);
  }
}

async function doSync(userId: string): Promise<SyncResult> {
  const cred = await credential(userId);
  if (!cred) throw new SimplefinError("SimpleFIN isn't connected.");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { timezone: true } });

  let accessUrl: string;
  try {
    accessUrl = decryptSecret(cred.secret);
  } catch {
    await prisma.apiCredential.update({ where: { id: cred.id }, data: { lastError: "Stored SimpleFIN access couldn't be read. Disconnect and connect again." } });
    throw new SimplefinError("Stored SimpleFIN access couldn't be read. Disconnect and connect again.");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const start = cred.lastSyncedAt
    ? Math.max(nowSec - HISTORY_DAYS * DAY, Math.floor(cred.lastSyncedAt.getTime() / 1000) - OVERLAP_DAYS * DAY)
    : nowSec - HISTORY_DAYS * DAY;

  let set;
  try {
    set = await fetchAccounts(accessUrl, start);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "SimpleFIN sync failed.";
    await prisma.apiCredential.update({ where: { id: cred.id }, data: { lastError: msg } });
    throw e;
  }
  const seenAt = new Date();

  // 1. Record every account SimpleFIN returned
  const stored = await Promise.all(
    set.accounts.map((a) => {
      const data = {
        institution: institutionOf(a, set),
        name: a.name?.trim() || "Account",
        currency: a.currency ?? null,
        balance: Number(a.balance) || 0,
        balanceDate: new Date((a["balance-date"] || nowSec) * 1000),
        lastSeenAt: seenAt,
      };
      return prisma.bankAccount.upsert({
        where: { userId_provider_externalId: { userId, provider: PROVIDER, externalId: a.id } },
        create: { userId, provider: PROVIDER, externalId: a.id, ...data },
        update: data,
      });
    })
  );

  // 2. Auto-link new accounts to debts that aren't linked yet
  const today = dayIn(nowSec, user.timezone);
  const debts = await prisma.debt.findMany({ where: { userId, paidOffAt: null }, include: { bankAccount: { select: { id: true } } } });
  const openDebts = debts
    .filter((d) => !d.bankAccount)
    .map((d) => ({ id: d.id, lender: d.lender, type: d.type, balance: estimatedBalance(serializeDebt(d) as DebtInput, today).balance }));
  const openAccounts = stored
    .filter((a) => !a.debtId && !a.ignored)
    .map((a) => ({ id: a.id, institution: a.institution, name: a.name, balance: a.balance.toNumber() }));
  const proposals = proposeLinks(openDebts, openAccounts);
  for (const [accountId, debtId] of proposals) {
    await prisma.bankAccount.update({ where: { id: accountId }, data: { debtId } });
  }

  // 3. Linked accounts: balance and payments
  const linked = await prisma.bankAccount.findMany({ where: { userId, provider: PROVIDER, debtId: { not: null } } });
  let balancesUpdated = 0;
  let paymentsAdded = 0;
  for (const acct of linked) {
    const raw = set.accounts.find((a) => a.id === acct.externalId);
    if (!raw) continue;
    balancesUpdated += await applyBalance(acct.debtId!, acct.balance.toNumber(), acct.balanceDate, user.timezone);

    const payments = (raw.transactions ?? [])
      .filter((t) => !t.pending && t.posted > 0 && Number(t.amount) > 0)
      .map((t) => ({
        userId,
        debtId: acct.debtId!,
        source: PROVIDER,
        externalId: `${acct.externalId}:${t.id}`,
        date: asDate(dayIn(t.transacted_at || t.posted, user.timezone)),
        amount: Math.round(Number(t.amount) * 100) / 100,
        description: (t.description || "Payment").slice(0, 200),
      }));
    if (payments.length) paymentsAdded += (await prisma.debtPayment.createMany({ data: payments, skipDuplicates: true })).count;
  }

  const warnings = reportedErrors(set);
  await prisma.apiCredential.update({
    where: { id: cred.id },
    data: { lastSyncedAt: seenAt, lastError: warnings.length ? warnings.join(" · ").slice(0, 1000) : null },
  });

  return { accounts: stored.length, linked: linked.length, newlyLinked: proposals.size, balancesUpdated, paymentsAdded, warnings };
}

/** Write the bank's balance onto the debt, unless the debt already has a newer verified balance. Returns 1 if changed. */
async function applyBalance(debtId: string, reported: number, balanceDate: Date, timezone: string): Promise<number> {
  const debt = await prisma.debt.findUnique({ where: { id: debtId }, select: { balance: true, balanceAsOf: true } });
  if (!debt) return 0;
  const asOf = asDate(dayIn(balanceDate.getTime() / 1000, timezone));
  const owed = owedOn(reported);
  // Keep the balance being replaced (e.g. the starting balance the user entered), then the bank's.
  await recordDebtReading(debtId, debt.balanceAsOf, debt.balance.toNumber(), "manual");
  await recordDebtReading(debtId, asOf, owed, "bank");
  if (asOf < debt.balanceAsOf) return 0;
  if (owed === debt.balance.toNumber() && asOf.getTime() === debt.balanceAsOf.getTime()) return 0;
  await prisma.debt.update({ where: { id: debtId }, data: { balance: owed, balanceAsOf: asOf } });
  return 1;
}

/** Link (or unlink with null) a bank account to a debt, applying its balance right away. */
export async function linkAccount(userId: string, bankAccountId: string, debtId: string | null, ignored = false) {
  const acct = await prisma.bankAccount.findFirst({ where: { id: bankAccountId, userId } });
  if (!acct) throw new Error("NOT_FOUND");
  if (debtId) {
    const debt = await prisma.debt.findFirst({ where: { id: debtId, userId }, select: { id: true } });
    if (!debt) throw new Error("NOT_FOUND");
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { timezone: true } });
    await prisma.$transaction([
      // A debt follows one account: free it from any other.
      prisma.bankAccount.updateMany({ where: { userId, debtId, NOT: { id: acct.id } }, data: { debtId: null } }),
      prisma.bankAccount.update({ where: { id: acct.id }, data: { debtId, ignored: false } }),
    ]);
    await applyBalance(debtId, acct.balance.toNumber(), acct.balanceDate, user.timezone);
  } else {
    await prisma.bankAccount.update({ where: { id: acct.id }, data: { debtId: null, ignored } });
  }
}

/** What Settings shows: connection health, accounts and the debts they can link to. Never includes the Access URL. */
export async function simplefinStatus(userId: string) {
  const cred = await credential(userId);
  if (!cred) return { connected: false as const };
  const [accounts, debts] = await Promise.all([
    prisma.bankAccount.findMany({ where: { userId, provider: PROVIDER }, orderBy: [{ institution: "asc" }, { name: "asc" }] }),
    prisma.debt.findMany({ where: { userId, paidOffAt: null }, select: { id: true, lender: true, type: true }, orderBy: { createdAt: "asc" } }),
  ]);
  return {
    connected: true as const,
    connectedAt: cred.createdAt.toISOString(),
    lastSyncedAt: cred.lastSyncedAt?.toISOString() ?? null,
    lastError: cred.lastError,
    accounts: accounts.map((a) => ({
      id: a.id,
      institution: a.institution,
      name: a.name,
      balance: a.balance.toNumber(),
      balanceDate: a.balanceDate.toISOString(),
      debtId: a.debtId,
      ignored: a.ignored,
    })),
    debts,
  };
}
