import { NextRequest, NextResponse } from "next/server";
import YahooFinance from "yahoo-finance2";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { knownSector, sectorFromName, type SectorInfo } from "@/lib/journal/trend";

const yf = new YahooFinance({ suppressNotices: ["yahooSurvey"] });
// A company's sector doesn't change day to day; remember lookups for the life of the server.
const cache = new Map<string, SectorInfo | null>();
const ROUTINE_LOOKBACK_DAYS = 3;

/**
 * GET /api/market/sector?symbol=CAT&date=YYYY-MM-DD
 * The sector ETF a symbol trades with (CAT → XLI; RUT → IWM), and your most
 * recent daily-routine bias for that ETF (date = your local today).
 */
export async function GET(req: NextRequest) {
  try {
    const userId = await requireAuth();
    const symbol = (req.nextUrl.searchParams.get("symbol") ?? "").trim().toUpperCase().replace(/^\$/, "");
    if (!/^[A-Z./]{1,10}$/.test(symbol)) return NextResponse.json({ error: "symbol is required" }, { status: 400 });

    let sector = knownSector(symbol);
    if (!sector) {
      if (!cache.has(symbol)) {
        const profile = await yf
          .quoteSummary(symbol, { modules: ["assetProfile"] }, { validateResult: false })
          .then((q) => (q as { assetProfile?: { sector?: string } }).assetProfile?.sector ?? null)
          .catch(() => null);
        cache.set(symbol, sectorFromName(profile));
      }
      sector = cache.get(symbol) ?? null;
    }

    let routine: { bias: string; date: string } | null = null;
    const dateParam = req.nextUrl.searchParams.get("date");
    if (sector && dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      const today = new Date(`${dateParam}T00:00:00Z`);
      const entry = await prisma.marketRoutineEntry.findFirst({
        where: {
          userId,
          date: { lte: today, gte: new Date(today.getTime() - ROUTINE_LOOKBACK_DAYS * 864e5) },
          symbolBiases: { some: { symbol: sector.etf, bias: { not: null } } },
        },
        include: { symbolBiases: { where: { symbol: sector.etf } } },
        orderBy: { date: "desc" },
      });
      const b = entry?.symbolBiases[0]?.bias;
      if (entry && b) routine = { bias: b, date: entry.date.toISOString().slice(0, 10) };
    }

    return NextResponse.json({ symbol, sector, routine });
  } catch (error) {
    return handleApiError(error);
  }
}
