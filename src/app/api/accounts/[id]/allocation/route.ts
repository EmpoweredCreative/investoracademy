import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { getForwardDividends } from "@/lib/marketdata/dividends";
import { autoStyle, summarizeTrade, type SpecTrade } from "@/lib/portfolio/allocation";
import { openTradeRisks } from "@/lib/services/wheelCalculator";
import { regroupPositions } from "@/lib/portfolio/positions";

/**
 * GET /api/accounts/:id/allocation
 * Each held stock's portfolio category (chosen, or guessed) and forward dividend yield,
 * plus the open option trades sized by the capital they tie up.
 * Stock values come from the live feed on the client; this supplies the rest.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    const [underlyings, openOptions, stockLots] = await Promise.all([
      prisma.underlying.findMany({
        where: { accountId, account: { userId }, stockLots: { some: { remaining: { gt: 0 } } } },
        select: { id: true, symbol: true, style: true, currentPrice: true },
      }),
      prisma.strategyInstance.findMany({
        where: { accountId, account: { userId }, instrumentType: "OPTION", status: "OPEN" },
        include: {
          underlying: { select: { symbol: true } },
          ledgerEntries: { where: { type: { in: ["PREMIUM_CREDIT", "PREMIUM_DEBIT"] } }, select: { type: true, amount: true } },
        },
        orderBy: [{ strategyGroupId: "asc" }, { createdAt: "asc" }],
      }),
      prisma.stockLot.findMany({
        where: { accountId, account: { userId }, remaining: { not: 0 } },
        select: { underlyingId: true, remaining: true },
      }),
    ]);
    const rates = await getForwardDividends(underlyings.map((u) => u.symbol)).catch(() => ({}) as Record<string, number | null>);
    const styles = Object.fromEntries(
      underlyings.map((u) => {
        const price = u.currentPrice?.toNumber() ?? null;
        const rate = rates[u.symbol.toUpperCase()] ?? null;
        const yieldPct = rate != null && price ? rate / price : null;
        return [u.id, { style: u.style ?? autoStyle(u.symbol, yieldPct), auto: u.style == null, yield: yieldPct }];
      })
    );
    const trades: SpecTrade[] = openTradeRisks(regroupPositions(openOptions), stockLots).map(({ legs, risk }) =>
      summarizeTrade({
        id: legs[0].strategyGroupId ?? legs[0].id,
        symbol: legs[0].underlying.symbol,
        strategyType: legs[0].strategyType,
        legs: legs.map((l) => ({
          callPut: l.callPut,
          longShort: l.longShort,
          strike: l.strike?.toNumber() ?? null,
          quantity: l.quantity.minus(l.closedQuantity).toNumber(),
          expiration: l.expiration?.toISOString() ?? null,
        })),
        risk: risk.toNumber(),
        premium: legs
          .flatMap((l) => l.ledgerEntries)
          .reduce((sum, e) => sum + (e.type === "PREMIUM_CREDIT" ? 1 : -1) * Math.abs(e.amount.toNumber()), 0),
      })
    );
    return NextResponse.json({ styles, trades });
  } catch (error) {
    return handleApiError(error);
  }
}

const patchSchema = z.object({
  underlyingId: z.string().min(1),
  style: z.enum(["CORE", "GROWTH", "DIVIDEND"]).nullable(),
});

/** PATCH { underlyingId, style } — set a stock's category; null goes back to automatic. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    const { underlyingId, style } = patchSchema.parse(await req.json());
    const updated = await prisma.underlying.updateMany({
      where: { id: underlyingId, accountId, account: { userId } },
      data: { style },
    });
    if (!updated.count) return NextResponse.json({ error: "Holding not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
