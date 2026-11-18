/**
 * One-time move to the reworked Core Premium model.
 *
 *   npx tsx scripts/core-rework-migrate.ts            # dry run (rolled back), prints before → after
 *   npx tsx scripts/core-rework-migrate.ts --apply    # write it
 *
 * Per account:
 *   1. Core marks: the Investment account keeps SE and ZETA core and marks SOFI core + exiting.
 *      Other accounts keep the stocks they have marked core.
 *   2. Credit spreads synced from Schwab stop being forced to speculation (their shape decides now).
 *   3. Dividends get linked to their stock.
 *   4. The old plan bookkeeping goes: premium applied to basis comes back as available premium
 *      (premiumReduction reset), and reinvest signals are cleared.
 *   5. Every core stock's wheel income is recounted from its history.
 */
import "dotenv/config";
import { Prisma } from "@prisma/client";
import { prisma } from "../src/lib/db";
import { rebuildStockIncome } from "../src/lib/core/service";
import { getCoreSummary } from "../src/lib/core/summary";
import { WHEEL_STRATEGIES } from "../src/lib/core/wheelEligible";
import { isInterest } from "../src/lib/schwab/sync";

const APPLY = process.argv.includes("--apply");
class DryRunRollback extends Error {}

const PLAN: Record<string, { core: string[]; exiting: string[] }> = {
  Investment: { core: ["SE", "ZETA"], exiting: ["SOFI"] },
};

const money = (n: number | null | undefined) => (n == null ? "—" : `$${n.toFixed(2)}`);

async function before(tx: Prisma.TransactionClient, accountId: string) {
  const u = await tx.underlying.findMany({
    where: { accountId, wheelClassification: { category: "CORE" } },
    include: { stockLots: { where: { remaining: { gt: 0 } } }, premiumBucketEntries: true },
  });
  return new Map(
    u.map((x) => {
      const shares = x.stockLots.reduce((s, l) => s + l.remaining.toNumber(), 0);
      const paid = x.stockLots.reduce((s, l) => s + l.costBasis.div(l.quantity).mul(l.remaining).toNumber(), 0);
      const reduced = x.stockLots.reduce((s, l) => s + l.premiumReduction.div(l.quantity).mul(l.remaining).toNumber(), 0);
      const earned = x.premiumBucketEntries.filter((e) => e.kind === "PREMIUM_IN").reduce((s, e) => s + e.amount.toNumber(), 0);
      const waiting = x.premiumBucketEntries.reduce((s, e) => s + e.amount.toNumber(), 0);
      return [x.symbol, { earned, waiting, netCost: shares ? (paid - reduced) / shares : null }];
    })
  );
}

async function migrateAccount(accountId: string, name: string) {
  console.log(`\n=== ${name}`);
  try {
    await prisma.$transaction(
      async (tx) => {
        const old = await before(tx, accountId);

        // 1. Core marks.
        const plan = PLAN[name];
        if (plan) {
          const all = await tx.underlying.findMany({ where: { accountId }, include: { wheelClassification: true } });
          for (const u of all) {
            const core = plan.core.includes(u.symbol) || plan.exiting.includes(u.symbol);
            if (u.wheelClassification?.category === "CORE" && !core) {
              await tx.wealthWheelClassification.update({ where: { underlyingId: u.id }, data: { category: "SPECULATION" } });
              console.log(`  ${u.symbol}: no longer core`);
            }
            if (core) {
              await tx.wealthWheelClassification.upsert({
                where: { underlyingId: u.id },
                create: { accountId, underlyingId: u.id, category: "CORE" },
                update: { category: "CORE" },
              });
              const status = plan.exiting.includes(u.symbol) ? "EXITING" : "ACTIVE";
              await tx.corePlan.upsert({
                where: { underlyingId: u.id },
                create: { underlyingId: u.id, status },
                update: { status, ...(status === "EXITING" ? { shareGoal: null } : {}) },
              });
            }
          }
        }
        const coreStocks = await tx.underlying.findMany({
          where: { accountId, wheelClassification: { category: "CORE" } },
          select: { id: true, symbol: true },
        });
        for (const u of coreStocks) await tx.corePlan.upsert({ where: { underlyingId: u.id }, create: { underlyingId: u.id }, update: {} });

        // 2. Credit spreads follow their stock.
        const spreads = await tx.strategyInstance.findMany({
          where: {
            accountId,
            brokerSymbol: { not: null },
            strategyGroupId: { not: null },
            wheelCategoryOverride: "SPECULATION",
            strategyType: { in: [...WHEEL_STRATEGIES] },
          },
          select: { id: true },
        });
        if (spreads.length) {
          const ids = spreads.map((s) => s.id);
          await tx.strategyInstance.updateMany({ where: { id: { in: ids } }, data: { wheelCategoryOverride: null } });
          await tx.journalTrade.updateMany({ where: { strategyInstanceId: { in: ids } }, data: { wheelCategoryOverride: null } });
          console.log(`  ${ids.length} credit-spread leg(s) now follow their stock`);
        }

        // 3a. Bank and sweep interest the sync filed as dividends.
        const misfiled = (await tx.ledgerEntry.findMany({ where: { accountId, type: "DIVIDEND" }, select: { id: true, description: true } })).filter((d) =>
          isInterest(d.description ?? "")
        );
        if (misfiled.length) {
          await tx.ledgerEntry.updateMany({ where: { id: { in: misfiled.map((d) => d.id) } }, data: { type: "INTEREST" } });
          console.log(`  ${misfiled.length} interest payment(s) filed as dividends → interest`);
        }

        // 3b. Dividends → their stock (the sync wrote "… · SYM", or the symbol is in the description).
        const symbols = (await tx.underlying.findMany({ where: { accountId }, select: { id: true, symbol: true } })).sort(
          (a, b) => b.symbol.length - a.symbol.length
        );
        const divs = await tx.ledgerEntry.findMany({ where: { accountId, type: "DIVIDEND", underlyingId: null } });
        let linked = 0;
        for (const d of divs) {
          const text = (d.description ?? "").toUpperCase();
          const hit = symbols.find((s) => new RegExp(`(^|[^A-Z])${s.symbol.replace(".", "\\.")}([^A-Z]|$)`).test(text));
          if (!hit) continue;
          await tx.ledgerEntry.update({ where: { id: d.id }, data: { underlyingId: hit.id } });
          linked++;
        }
        console.log(`  Dividends linked to a stock: ${linked} of ${divs.length}`);

        // 4. Old bookkeeping.
        await tx.stockLot.updateMany({ where: { accountId }, data: { premiumReduction: 0 } });
        await tx.premiumBucketEntry.deleteMany({ where: { accountId, kind: { in: ["BASIS_APPLIED", "REINVEST_OUT"] } } });
        await tx.reinvestSignal.deleteMany({ where: { accountId } });

        // 5. Recount.
        for (const u of coreStocks) await rebuildStockIncome(tx, accountId, u.id);

        const now = await getCoreSummary(accountId, tx);
        for (const s of now.stocks) {
          const b = old.get(s.symbol);
          const i = s.income;
          console.log(`  ${s.symbol} (${s.status.toLowerCase()}, ${s.shares} shares)`);
          console.log(`    premium earned  ${money(b?.earned)} → wheel income ${money(i.total)}`);
          console.log(`      calls ${money(i.calls)} · puts ${money(i.puts)} · spreads ${money(i.spreads)} · dividends ${money(i.dividends)} · losing trades ${money(i.losses)}${s.lossFromCash ? ` · loss paid from cash ${money(s.lossFromCash)}` : ""}`);
          console.log(`    available       ${money(b?.waiting)} → ${money(s.available)}`);
          console.log(`    cost per share  ${money(b?.netCost)} → ${money(s.cost.yourCostPerShare)} (tax basis ${money(s.cost.taxBasisPerShare)}, price ${money(s.price)})`);
        }

        if (!APPLY) throw new DryRunRollback();
      },
      { timeout: 180_000, maxWait: 10_000 }
    );
    console.log("  Applied.");
  } catch (err) {
    if (err instanceof DryRunRollback) console.log("  (dry run, rolled back)");
    else throw err;
  }
}

async function main() {
  const accounts = await prisma.account.findMany({ where: { archivedAt: null }, select: { id: true, name: true } });
  for (const a of accounts) await migrateAccount(a.id, a.name);
  if (!APPLY) console.log("\nDry run complete. Re-run with --apply to write changes.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
