import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { buildCampaigns, type CampaignLeg } from "@/lib/journal/campaigns";

/**
 * GET /api/accounts/[id]/journal/insights/strategies
 *
 * Returns option trade performance grouped by strategy type.
 * Legs are rebuilt into trades ("campaigns"): multi-leg orders and legged-in condors
 * count once, a roll continues the trade it rolled, and P/L is summed across every leg.
 */

interface StrategyInsight {
  strategyType: string;
  label: string;
  totalTrades: number;
  closedTrades: number;
  openTrades: number;
  winners: number;
  losers: number;
  winRate: number;
  totalPnl: number;
  avgPnl: number;
  /** Trades that were rolled at least once, and the total number of rolls. */
  rolledTrades: number;
  totalRolls: number;
}

const STRATEGY_TYPE_LABELS: Record<string, string> = {
  BULL_PUT_SPREAD: "Bull Put Spread",
  BEAR_CALL_SPREAD: "Bear Call Spread",
  BULL_CALL_SPREAD: "Bull Call Spread",
  BEAR_PUT_SPREAD: "Bear Put Spread",
  IRON_CONDOR: "Iron Condor",
  IRON_BUTTERFLY: "Iron Butterfly",
  SHORT_STRANGLE: "Short Strangle",
  TIME_SPREAD: "Diagonal / Time Spread",
  COVERED_CALL: "Covered Call",
  SHORT_PUT: "Short Put",
  LEAP_CALL: "LEAP Call",
  LEAP_PUT: "LEAP Put",
  SHORT_CALL: "Short Call",
  LONG_CALL: "Long Call",
  LONG_PUT: "Long Put",
  CUSTOM: "Custom multi-leg",
};

function getStrategyLabel(strategyType: string | null): string {
  if (!strategyType) return STRATEGY_TYPE_LABELS.CUSTOM;
  return STRATEGY_TYPE_LABELS[strategyType] ?? strategyType;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;

    const account = await prisma.account.findFirst({
      where: { id: accountId, userId },
    });
    if (!account) {
      return NextResponse.json(
        { error: "Account not found" },
        { status: 404 }
      );
    }

    // Every option leg, rebuilt into trades (multi-leg orders, legged-in condors, rolls).
    const [instances, underlyings, stockLedger] = await Promise.all([
      prisma.strategyInstance.findMany({
        where: { accountId, instrumentType: "OPTION", callPut: { not: null }, strike: { not: null } },
        include: { ledgerEntries: { orderBy: { occurredAt: "asc" }, take: 1, select: { occurredAt: true } } },
      }),
      prisma.underlying.findMany({
        where: { accountId },
        select: { id: true, symbol: true, _count: { select: { stockLots: true } } },
      }),
      // Stock buys/sells name the symbol in the description ("Bought 100 KO @ 61.2").
      prisma.ledgerEntry.findMany({
        where: { accountId, type: { in: ["STOCK_BUY", "STOCK_SELL"] } },
        select: { description: true },
      }),
    ]);
    // Symbols the account has held shares in, now or before: short calls there were covered.
    const tradedSymbols = new Set(
      stockLedger.map((e) => e.description?.match(/^(?:Bought|Sold)\s+[\d.]+\s+([A-Z.\-/]+)/)?.[1]).filter(Boolean)
    );
    const sharesHeldFor = new Set(
      underlyings.filter((u) => u._count.stockLots > 0 || tradedSymbols.has(u.symbol.toUpperCase())).map((u) => u.id)
    );
    const campaigns = buildCampaigns(
      instances.map<CampaignLeg>((i) => ({
        id: i.id,
        underlyingId: i.underlyingId,
        callPut: i.callPut!,
        short: i.longShort === "SHORT",
        strike: i.strike!.toNumber(),
        quantity: i.quantity.toNumber(),
        expiration: i.expiration?.getTime() ?? null,
        openedAt: (i.ledgerEntries[0]?.occurredAt ?? i.createdAt).getTime(),
        closedAt: i.status === "FINALIZED" ? (i.finalizedAt ?? i.updatedAt).getTime() : null,
        pnl: i.status === "FINALIZED" && i.realizedOptionProfit != null ? i.realizedOptionProfit.toNumber() : null,
        strategyType: i.strategyType,
        groupId: i.strategyGroupId,
      })),
      sharesHeldFor
    );

    type Position = { strategyType: string; pnl: number | null; closed: boolean; rolls: number };
    const positions: Position[] = campaigns.map((c) => ({
      strategyType: c.strategyType,
      pnl: c.closed ? c.pnl : null,
      closed: c.closed,
      rolls: c.rolls,
    }));

    // Aggregate by strategy type (use "SINGLE_LEG" for null)
    const byStrategy = new Map<
      string,
      { closed: number; open: number; winners: number; losers: number; totalPnl: number; rolled: number; rolls: number }
    >();

    for (const pos of positions) {
      const key = pos.strategyType;
      if (!byStrategy.has(key)) {
        byStrategy.set(key, {
          closed: 0,
          open: 0,
          winners: 0,
          losers: 0,
          totalPnl: 0,
          rolled: 0,
          rolls: 0,
        });
      }
      const agg = byStrategy.get(key)!;
      if (pos.rolls > 0) {
        agg.rolled++;
        agg.rolls += pos.rolls;
      }
      if (pos.closed && pos.pnl !== null) {
        agg.closed++;
        agg.totalPnl += pos.pnl;
        if (pos.pnl > 0) agg.winners++;
        else agg.losers++;
      } else {
        agg.open++;
      }
    }

    const strategyInsights: StrategyInsight[] = [];
    for (const [strategyType, agg] of byStrategy.entries()) {
      const totalTrades = agg.closed + agg.open;
      if (totalTrades === 0) continue;
      const winRate =
        agg.closed > 0 ? (agg.winners / agg.closed) * 100 : 0;
      const avgPnl = agg.closed > 0 ? agg.totalPnl / agg.closed : 0;
      strategyInsights.push({
        strategyType,
        label: getStrategyLabel(strategyType),
        totalTrades,
        closedTrades: agg.closed,
        openTrades: agg.open,
        winners: agg.winners,
        losers: agg.losers,
        winRate: parseFloat(winRate.toFixed(1)),
        totalPnl: parseFloat(agg.totalPnl.toFixed(2)),
        avgPnl: parseFloat(avgPnl.toFixed(2)),
        rolledTrades: agg.rolled,
        totalRolls: agg.rolls,
      });
    }

    strategyInsights.sort((a, b) => b.totalTrades - a.totalTrades);

    const summary = {
      totalStrategies: positions.length,
      totalClosed: strategyInsights.reduce((s, i) => s + i.closedTrades, 0),
      totalPnl: parseFloat(
        strategyInsights
          .reduce((s, i) => s + i.totalPnl, 0)
          .toFixed(2)
      ),
      avgPnl:
        strategyInsights.reduce((s, i) => s + i.closedTrades, 0) > 0
          ? parseFloat(
              (
                strategyInsights.reduce((s, i) => s + i.totalPnl, 0) /
                strategyInsights.reduce((s, i) => s + i.closedTrades, 0)
              ).toFixed(2)
            )
          : 0,
    };

    return NextResponse.json({
      summary,
      byStrategy: strategyInsights,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
