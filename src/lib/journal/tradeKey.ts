import { prisma } from "@/lib/db";

/**
 * A journal trade's key, which its screenshots and notes hang off: the legs'
 * strategyGroupId for a multi-leg trade (one condor, one page), else the
 * JournalTrade id.
 */
export function tradeKeyOf(trade: { id: string; strategyInstance?: { strategyGroupId: string | null } | null }) {
  return trade.strategyInstance?.strategyGroupId ?? trade.id;
}

/**
 * The canonical key for `key` in this account, or null if it isn't a trade here.
 * A leg's own id resolves to its group's key, so links to either land on one page.
 */
export async function resolveTradeKey(accountId: string, key: string): Promise<string | null> {
  // A trade plan's id is its key from the moment it's made (its legs adopt it once filled).
  const plan = await prisma.tradePlan.findFirst({ where: { id: key, accountId }, select: { id: true } });
  if (plan) return key;
  const grouped = await prisma.strategyInstance.findFirst({
    where: { accountId, strategyGroupId: key, journalTrade: { isNot: null } },
    select: { id: true },
  });
  if (grouped) return key;
  const trade = await prisma.journalTrade.findFirst({
    where: { id: key, accountId },
    select: { id: true, strategyInstance: { select: { strategyGroupId: true } } },
  });
  return trade ? tradeKeyOf(trade) : null;
}

/** Prisma filter for the JournalTrade legs behind a (canonical) trade key. */
export function tradeKeyWhere(key: string) {
  return { OR: [{ id: key }, { strategyInstance: { is: { strategyGroupId: key } } }] };
}
