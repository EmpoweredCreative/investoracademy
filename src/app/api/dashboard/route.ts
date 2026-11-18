import { NextRequest, NextResponse, after } from "next/server";
import { maybeSyncSimplefin } from "@/lib/simplefin/sync";
import { debtProgress } from "@/lib/dashboard/debtReduction";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { loadFoundation, netWorthHistory } from "@/lib/foundation/store";
import { getLiveQuotes } from "@/lib/marketdata/liveQuotes";
import { getForwardDividends } from "@/lib/marketdata/dividends";
import { getEconomicCalendar, weekStartET } from "@/lib/marketdata/econCalendar";
import { ACCOUNT_SNAPSHOT_INCLUDE, buildAccountSnapshot, holdingSymbols } from "@/lib/services/accountSnapshot";
import { getRoutine } from "@/lib/services/marketRoutine";
import { attentionItems, type HoldingSignal } from "@/lib/dashboard/attention";
import { investingYear, type LotRow } from "@/lib/dashboard/investing";
import { ROUTINE_STEP_KEYS } from "@/lib/routineSteps";
import { roiForMonth, type RoiAccount } from "@/lib/dashboard/accountRoi";
import { scoreboard } from "@/lib/dashboard/scoreboard";

export const dynamic = "force-dynamic";

const MAIN_INDICES = ["SPY", "QQQ", "DIA", "IWM"];

/** GET ?date=YYYY-MM-DD (the person's local date) — everything the dashboard shows. */
export async function GET(req: NextRequest) {
  try {
    const userId = await requireAuth();
    // Refresh bank balances after responding when they're stale; the next load shows them.
    after(() => maybeSyncSimplefin(userId));
    const param = req.nextUrl.searchParams.get("date");
    const foundationData = await loadFoundation(userId);
    const today = param && /^\d{4}-\d{2}-\d{2}$/.test(param) ? param : foundationData.today;
    const year = Number(today.slice(0, 4));

    // ── Investment accounts (live, valued with live quotes) ──
    const accounts = await prisma.account.findMany({
      where: { userId, archivedAt: null },
      include: ACCOUNT_SNAPSHOT_INCLUDE,
      orderBy: { createdAt: "asc" },
    });
    const quotes = await getLiveQuotes(accounts.flatMap(holdingSymbols));
    const snapshots = accounts.map((a) => ({ account: a, snap: buildAccountSnapshot(a, quotes) }));
    const live = snapshots.filter((s) => s.account.mode !== "SIMULATED");
    const invested = live.reduce((s, x) => s + x.snap.netLiq, 0);
    const dayChange = live.reduce((s, x) => s + x.snap.dayChange, 0);
    const holdings: HoldingSignal[] = live.flatMap((x) =>
      x.snap.holdings.map((h) => ({
        symbol: h.symbol,
        accountId: x.account.id,
        unrealizedPct: h.unrealized != null && h.costBasis > 0 ? (h.unrealized / h.costBasis) * 100 : null,
        dayPct: h.changePct,
      }))
    );

    // ── Investing year (live accounts) ──
    const liveIds = live.map((x) => x.account.id);
    const from = new Date(Date.UTC(year - 1, 9, 1)); // Oct 1 last year: 3 months of run-rate before January
    const [ledgerRows, lotRows] = await Promise.all([
      prisma.ledgerEntry.findMany({
        where: { accountId: { in: liveIds }, occurredAt: { gte: from } },
        select: { accountId: true, type: true, amount: true, occurredAt: true, description: true, strategyInstance: { select: { strategyType: true } } },
      }),
      prisma.stockLot.findMany({
        where: { accountId: { in: liveIds }, acquiredAt: { gte: new Date(Date.UTC(year, 0, 1)) } },
        select: { accountId: true, acquiredAt: true, quantity: true, costBasis: true, fundedBy: true, premiumFundedQty: true, underlying: { select: { symbol: true } } },
      }),
    ]);
    const shares = new Map<string, number>();
    for (const x of live) for (const h of x.snap.holdings) if (h.shares > 0) shares.set(h.symbol, (shares.get(h.symbol) ?? 0) + h.shares);
    const rates = await getForwardDividends([...shares.keys()]);
    const investing = investingYear({
      year,
      today,
      ledger: ledgerRows.map((e) => ({
        accountId: e.accountId,
        type: e.type,
        amount: e.amount.toNumber(),
        occurredAt: e.occurredAt.toISOString(),
        strategyType: e.strategyInstance?.strategyType ?? null,
        description: e.description,
      })),
      lots: lotRows.map<LotRow>((l) => ({
        accountId: l.accountId,
        symbol: l.underlying.symbol,
        acquiredAt: l.acquiredAt.toISOString(),
        quantity: l.quantity.toNumber(),
        costBasis: l.costBasis.toNumber(),
        fundedBy: l.fundedBy,
        premiumFundedQty: l.premiumFundedQty.toNumber(),
      })),
      dividendHoldings: [...shares.entries()].map(([symbol, n]) => ({ symbol, shares: n, annualDividend: rates[symbol] ?? null })),
    });

    // ── ROI on account value (accounts set to track ROI) ──
    const trackedAccounts = live.filter((x) => x.account.trackRoi);
    const snapshotRows = await prisma.accountValueSnapshot.findMany({
      where: { accountId: { in: trackedAccounts.map((x) => x.account.id) } },
    });
    const ledgerFor = (accountId: string) =>
      ledgerRows
        .filter((e) => e.accountId === accountId)
        .map((e) => ({
          accountId: e.accountId,
          type: e.type,
          amount: e.amount.toNumber(),
          occurredAt: e.occurredAt.toISOString(),
          strategyType: e.strategyInstance?.strategyType ?? null,
          description: e.description,
        }));
    const roiAccounts: RoiAccount[] = trackedAccounts.map(({ account, snap }) => {
      const ledger = ledgerFor(account.id);
      // This year plus the end of last year (January compares against December).
      const months = [year - 1, year].flatMap(
        (y) => investingYear({ year: y, today, ledger, lots: [], dividendHoldings: [] }).months
      ).filter((m) => !m.projected);
      return {
        id: account.id,
        name: account.name,
        valueNow: snap.netLiq,
        snapshots: Object.fromEntries(
          snapshotRows.filter((r) => r.accountId === account.id).map((r) => [r.month.toISOString().slice(0, 7), r.value.toNumber()])
        ),
        deposits: Object.fromEntries(months.map((m) => [m.month, m.deposits])),
        income: Object.fromEntries(months.map((m) => [m.month, m.total])),
      };
    });
    const roiMonths = Object.fromEntries(
      [...investing.months.map((m) => m.month), `${year - 1}-12`, `${year - 1}-11`]
        .filter((m) => m <= today.slice(0, 7))
        .map((m) => [m, roiForMonth(roiAccounts, m, today.slice(0, 7))])
    );

    // ── Routine, events ──
    const [routine, environment, calendar] = await Promise.all([
      getRoutine(userId, today),
      prisma.marketEnvironment.findUnique({ where: { userId_date: { userId, date: new Date(today + "T00:00:00.000Z") } } }),
      getEconomicCalendar(weekStartET(), 14).catch(() => []),
    ]);
    const biases = (routine.routine?.symbolBiases ?? []).filter((b) => MAIN_INDICES.includes(b.symbol) && b.bias);
    const bulls = biases.filter((b) => b.bias === "BULLISH").length;
    const bears = biases.filter((b) => b.bias === "BEARISH").length;
    const bias = biases.length ? (bulls > bears ? "BULLISH" : bears > bulls ? "BEARISH" : "NEUTRAL") : null;
    const upcoming = calendar.filter((e) => e.date >= today);

    // ── Foundation ──
    const s = foundationData.summary;
    // Balance readings (starting balances and bank balances) behind the debt reduction card.
    const readingRows = await prisma.debtBalanceSnapshot.findMany({
      where: { debtId: { in: s.debt.items.map((a) => a.id) } },
      select: { debtId: true, date: true, balance: true },
    });
    const readings = new Map<string, { date: string; balance: number }[]>();
    for (const r of readingRows) {
      const list = readings.get(r.debtId) ?? [];
      list.push({ date: r.date.toISOString().slice(0, 10), balance: r.balance.toNumber() });
      readings.set(r.debtId, list);
    }
    const history = await netWorthHistory(userId, foundationData.today, { assets: s.assets.total, liabilities: s.debt.total, liquid: s.assets.liquid });
    const foundationReady = foundationData.profile.type != null;

    return NextResponse.json({
      today,
      foundation: {
        ready: foundationReady,
        profileType: foundationData.profile.type,
        summary: s,
        history,
        assets: [
          ...foundationData.assets.map((a) => ({ type: a.type, value: a.value })),
          ...foundationData.tradingAssets.map((t) => ({ type: "INVESTMENT", value: t.value })),
        ],
        businessNet: foundationData.business?.pnl.monthsWithData ? foundationData.business.pnl.average.recurringNet : null,
      },
      investing: {
        invested,
        dayChange,
        dayChangePct: invested - dayChange > 0 ? (dayChange / (invested - dayChange)) * 100 : 0,
        accounts: snapshots.map(({ account, snap }) => ({ id: account.id, name: account.name, mode: account.mode, value: snap.netLiq, dayChange: snap.dayChange })),
        year: investing,
      },
      routine: {
        done: routine.routine?.stepsCompleted.length ?? 0,
        total: ROUTINE_STEP_KEYS.length,
        bias,
        environment: environment?.environmentLabel ?? null,
      },
      nextEvent: upcoming.find((e) => e.high) ?? null,
      scoreboard: scoreboard({
        today,
        year: investing,
        personalMonthly: foundationReady ? s.cashFlow.monthly : null,
        netWorth: s.netWorth,
        history,
        roiMonths,
        debts: s.debt.items.map((a) => ({
          balance: a.balance,
          apr: a.apr,
          payment: foundationData.debts.find((x) => x.id === a.id)?.monthlyPayment ?? a.payment,
        })),
        debtProgress: debtProgress(
          s.debt.items.map((a) => {
            const record = foundationData.debts.find((x) => x.id === a.id)!;
            return {
              readings: [
                { date: record.balanceAsOf, balance: record.balance },
                ...(readings.get(a.id) ?? []),
              ],
              now: { date: foundationData.today, balance: a.balance, estimated: a.balanceEstimated },
            };
          }),
          foundationData.today.slice(0, 7)
        ),
      }),
      attention: attentionItems({
        today,
        foundation: foundationReady ? s : null,
        debts: foundationData.debts.map((d) => ({ lender: d.lender, balanceAsOf: d.balanceAsOf, paidOffAt: d.paidOffAt })),
        holdings,
        events: upcoming,
      }),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
