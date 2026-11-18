/**
 * Recount every core stock's wheel income from its history (closed wheel trades and
 * dividends since its count-from date). Spending you recorded is kept.
 *
 *   npx tsx scripts/rebuild-core-buckets.ts                  # dry run (rolled back)
 *   npx tsx scripts/rebuild-core-buckets.ts --apply          # write changes
 *   npx tsx scripts/rebuild-core-buckets.ts --account=<id>   # one account only
 */
import "dotenv/config";
import { prisma } from "../src/lib/db";
import { rebuildStockIncome } from "../src/lib/core/service";
import { getCoreSummary } from "../src/lib/core/summary";

const APPLY = process.argv.includes("--apply");
const accountArg = process.argv.find((a) => a.startsWith("--account="))?.split("=")[1];

class DryRunRollback extends Error {}

async function rebuildAccount(accountId: string, name: string) {
  console.log(`\n=== ${name} (${accountId})`);
  try {
    await prisma.$transaction(
      async (tx) => {
        const stocks = await tx.underlying.findMany({
          where: { accountId, wheelClassification: { category: "CORE" } },
          select: { id: true },
        });
        for (const s of stocks) await rebuildStockIncome(tx, accountId, s.id);
        for (const s of (await getCoreSummary(accountId, tx)).stocks) {
          console.log(`  ${s.symbol.padEnd(6)} wheel income $${s.income.total.toFixed(2)} · available $${s.available.toFixed(2)}`);
        }
        if (!APPLY) throw new DryRunRollback();
      },
      { timeout: 120_000, maxWait: 10_000 }
    );
    console.log("  Applied.");
  } catch (err) {
    if (err instanceof DryRunRollback) console.log("  (dry run, rolled back)");
    else throw err;
  }
}

async function main() {
  const accounts = await prisma.account.findMany({
    where: accountArg ? { id: accountArg } : { archivedAt: null },
    select: { id: true, name: true },
  });
  for (const a of accounts) await rebuildAccount(a.id, a.name);
  if (!APPLY) console.log("\nDry run complete. Re-run with --apply to write changes.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
