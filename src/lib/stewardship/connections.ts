/**
 * Provider connections: one credential per user and provider, reused across budgets
 * without asking again. Accounts or teams are assigned to a budget one by one; nothing
 * is included automatically. Disconnecting deletes the credential and stops future
 * reads; records already imported stay (they're your history) and can be excluded.
 */
import { fileLikeBefore } from "./activity";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { addDays, dbDate, fromDbDate, todayIn } from "./months";
import { ownedBudget, StewardshipError } from "./service";
import {
  listSources,
  mercurySources,
  mercuryTransactions,
  PROVIDERS,
  ProviderError,
  tillageInvoices,
  type ProviderId,
} from "./providers";

const OVERLAP_DAYS = 10;

export const encryptionReady = () => {
  try {
    encryptSecret("probe");
    return true;
  } catch {
    return false;
  }
};

export async function connectionStatus(userId: string) {
  const rows = await prisma.stewardshipConnection.findMany({ where: { userId } });
  return (Object.keys(PROVIDERS) as ProviderId[]).map((id) => {
    const c = rows.find((r) => r.provider === id);
    return {
      ...PROVIDERS[id],
      connected: !!c && c.status !== "disconnected" && !!c.credentialEnc,
      connectionId: c?.id ?? null,
      status: c?.status ?? "not-connected",
      lastSyncAt: c?.lastSyncAt?.toISOString() ?? null,
      lastError: c?.lastError ?? null,
      available: encryptionReady(),
    };
  });
}

export async function connectProvider(userId: string, provider: ProviderId, token: string, f: typeof fetch = fetch) {
  if (!encryptionReady()) throw new StewardshipError("Connections need TOKEN_ENCRYPTION_KEY set on the server.", 503);
  const key = z.string().trim().min(10).max(500).parse(token);
  let sources;
  try {
    sources = await listSources(provider, key, f);
  } catch (e) {
    if (e instanceof ProviderError) throw new StewardshipError(e.message, e.status === 401 ? 400 : e.status);
    throw e;
  }
  const row = await prisma.stewardshipConnection.upsert({
    where: { userId_provider: { userId, provider } },
    create: { userId, provider, credentialEnc: encryptSecret(key), status: "active" },
    update: { credentialEnc: encryptSecret(key), status: "active", lastError: null },
  });
  return { connectionId: row.id, sources };
}

async function credential(userId: string, provider: ProviderId) {
  const c = await prisma.stewardshipConnection.findUnique({ where: { userId_provider: { userId, provider } } });
  if (!c || !c.credentialEnc || c.status === "disconnected") throw new StewardshipError(`${PROVIDERS[provider].label} isn't connected.`, 400);
  return { connection: c, token: decryptSecret(c.credentialEnc) };
}

export async function providerSources(userId: string, provider: ProviderId, f: typeof fetch = fetch) {
  const { token } = await credential(userId, provider);
  try {
    return await listSources(provider, token, f);
  } catch (e) {
    if (e instanceof ProviderError) throw new StewardshipError(e.message, e.status);
    throw e;
  }
}

export async function budgetAssignments(userId: string, budgetId: string) {
  await ownedBudget(userId, budgetId);
  const rows = await prisma.budgetSourceAssignment.findMany({ where: { budgetId }, include: { connection: true } });
  return rows.map((r) => ({
    id: r.id,
    provider: r.connection.provider as ProviderId,
    externalId: r.externalId,
    label: r.label,
    since: fromDbDate(r.since),
    lastSyncAt: r.lastSyncAt?.toISOString() ?? null,
  }));
}

export async function assignSource(userId: string, budgetId: string, provider: ProviderId, externalId: string, label: string, since: string) {
  await ownedBudget(userId, budgetId);
  const { connection } = await credential(userId, provider);
  return prisma.budgetSourceAssignment.upsert({
    where: { budgetId_connectionId_externalId: { budgetId, connectionId: connection.id, externalId } },
    create: { budgetId, connectionId: connection.id, externalId, label: label.slice(0, 80), since: dbDate(since) },
    update: { label: label.slice(0, 80), since: dbDate(since) },
  });
}

export async function unassignSource(userId: string, budgetId: string, assignmentId: string) {
  await ownedBudget(userId, budgetId);
  await prisma.budgetSourceAssignment.deleteMany({ where: { id: assignmentId, budgetId } });
}

export async function disconnectProvider(userId: string, provider: ProviderId) {
  await prisma.stewardshipConnection.updateMany({
    where: { userId, provider },
    data: { credentialEnc: null, status: "disconnected" },
  });
  const c = await prisma.stewardshipConnection.findUnique({ where: { userId_provider: { userId, provider } } });
  if (c) await prisma.budgetSourceAssignment.deleteMany({ where: { connectionId: c.id } });
}

/**
 * Sync every source assigned to this budget. Idempotent: provider ids are stable, a
 * pending record becomes posted in place, a cancelled one is removed unless you edited it.
 */
export async function syncBudget(userId: string, budgetId: string, f: typeof fetch = fetch) {
  const budget = await ownedBudget(userId, budgetId);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  const today = todayIn(user?.timezone ?? "America/New_York");
  const assignments = await prisma.budgetSourceAssignment.findMany({ where: { budgetId }, include: { connection: true } });
  const result = { added: 0, updated: 0, removed: 0, filed: 0, invoices: 0, unreadableInvoices: 0, errors: [] as string[] };
  const newIds: string[] = [];
  for (const a of assignments) {
    const provider = a.connection.provider as ProviderId;
    if (!a.connection.credentialEnc) continue;
    const token = decryptSecret(a.connection.credentialEnc);
    const from = a.lastSyncAt ? addDays(a.lastSyncAt.toISOString().slice(0, 10), -OVERLAP_DAYS) : fromDbDate(a.since)!;
    try {
      if (provider === "mercury") {
        // The balance is read separately so a balance hiccup never blocks transactions.
        const acct = await mercurySources(token, f)
          .then((list) => list.find((x) => x.externalId === a.externalId))
          .catch(() => undefined);
        if (acct?.balance != null) {
          await prisma.budgetSourceAssignment.update({ where: { id: a.id }, data: { balance: BigInt(acct.balance), balanceAt: new Date() } });
        }
        for (const t of await mercuryTransactions(token, a.externalId, from, f)) {
          const key = { budgetId_source_externalId: { budgetId, source: "mercury", externalId: t.externalId } };
          const existing = await prisma.budgetTransaction.findUnique({ where: key });
          if (t.void) {
            if (existing && !existing.userEditedAt) {
              await prisma.budgetTransaction.delete({ where: { id: existing.id } });
              result.removed++;
            }
            continue;
          }
          if (existing) {
            await prisma.budgetTransaction.update({
              where: { id: existing.id },
              data: { date: dbDate(t.date), amount: BigInt(t.amount), pending: t.pending, counterparty: t.counterparty },
            });
            result.updated++;
          } else {
            const created = await prisma.budgetTransaction.create({
              data: {
                budgetId,
                source: "mercury",
                externalId: t.externalId,
                sourceAccount: a.label,
                date: dbDate(t.date),
                amount: BigInt(t.amount),
                description: t.description.slice(0, 200),
                counterparty: t.counterparty,
                pending: t.pending,
                isTransfer: t.isTransfer,
              },
              select: { id: true },
            });
            newIds.push(created.id);
            result.added++;
          }
        }
      } else {
        for (const inv of await tillageInvoices(token, from, f)) {
          if (inv.total == null) result.unreadableInvoices++;
          await prisma.budgetInvoice.upsert({
            where: { budgetId_source_externalId: { budgetId, source: "tillage", externalId: inv.externalId } },
            create: {
              budgetId,
              source: "tillage",
              externalId: inv.externalId,
              number: inv.number,
              customer: inv.customer,
              issuedOn: inv.issuedOn ? dbDate(inv.issuedOn) : null,
              dueOn: inv.dueOn ? dbDate(inv.dueOn) : null,
              total: BigInt(inv.total ?? 0),
              reportedPaid: BigInt(inv.paid ?? 0),
              status: inv.total == null ? "unreadable" : inv.status,
            },
            update: {
              number: inv.number,
              customer: inv.customer,
              dueOn: inv.dueOn ? dbDate(inv.dueOn) : null,
              total: BigInt(inv.total ?? 0),
              reportedPaid: BigInt(inv.paid ?? 0),
              status: inv.total == null ? "unreadable" : inv.status,
            },
          });
          result.invoices++;
        }
      }
      await prisma.budgetSourceAssignment.update({ where: { id: a.id }, data: { lastSyncAt: new Date() } });
      await prisma.stewardshipConnection.update({ where: { id: a.connection.id }, data: { lastSyncAt: new Date(), status: "active", lastError: null } });
    } catch (e) {
      const msg = e instanceof ProviderError ? e.message : "Sync failed.";
      result.errors.push(`${PROVIDERS[provider].label} · ${a.label}: ${msg}`);
      await prisma.stewardshipConnection.update({ where: { id: a.connection.id }, data: { status: "error", lastError: msg } });
    }
  }
  // New records from a payee you've filed before go to the same line.
  result.filed = await fileLikeBefore(budgetId, newIds);
  void budget;
  void today;
  return result;
}

/** Confirm an invoice ↔ deposit match (from a suggestion or by hand). The deposit is the actual; the invoice keeps only its open balance. */
export async function confirmMatch(userId: string, budgetId: string, invoiceId: string, transactionId: string | null, depositTxnIdToUnmatch?: string) {
  await ownedBudget(userId, budgetId);
  const inv = await prisma.budgetInvoice.findFirst({ where: { id: invoiceId, budgetId } });
  if (!inv) throw new StewardshipError("Invoice not found", 404, "NOT_FOUND");
  if (depositTxnIdToUnmatch) {
    await prisma.budgetTransaction.updateMany({ where: { id: depositTxnIdToUnmatch, budgetId, invoiceId }, data: { invoiceId: null, userEditedAt: new Date() } });
  }
  if (transactionId) {
    const t = await prisma.budgetTransaction.findFirst({ where: { id: transactionId, budgetId } });
    if (!t) throw new StewardshipError("Transaction not found", 404, "NOT_FOUND");
    if (t.amount <= BigInt(0)) throw new StewardshipError("Only money coming in can pay an invoice.");
    await prisma.budgetTransaction.update({
      where: { id: t.id },
      data: { invoiceId, lineId: t.lineId ?? inv.lineId, userEditedAt: new Date() },
    });
  }
  return { ok: true };
}
