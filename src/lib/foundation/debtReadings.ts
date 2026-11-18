import { prisma } from "@/lib/db";

/**
 * Balance readings: every balance the user enters or the bank reports is kept
 * (one per debt per day), so editing or syncing a debt never loses where it started.
 * A bank reading replaces a manual one on the same day; a manual one never replaces the bank's.
 */
export async function recordDebtReading(debtId: string, date: Date, balance: number, source: "bank" | "manual") {
  const key = { debtId_date: { debtId, date } };
  if (source === "manual") {
    const existing = await prisma.debtBalanceSnapshot.findUnique({ where: key, select: { source: true } });
    if (existing?.source === "bank") return;
  }
  await prisma.debtBalanceSnapshot.upsert({
    where: key,
    create: { debtId, date, balance, source },
    update: { balance, source },
  });
}

/** After a debt is created or edited by hand: keep its balance as a reading. */
export async function recordManualReading(row: unknown) {
  const d = row as { id?: string; balance?: { toNumber(): number }; balanceAsOf?: Date };
  if (!d?.id || !d.balance || !d.balanceAsOf) return;
  await recordDebtReading(d.id, d.balanceAsOf, d.balance.toNumber(), "manual");
}
