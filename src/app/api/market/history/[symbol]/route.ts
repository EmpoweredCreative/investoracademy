import { NextRequest, NextResponse } from "next/server";
import YahooFinance from "yahoo-finance2";
import { requireAuth, handleApiError } from "@/lib/api-helpers";

const yf = new YahooFinance({ suppressNotices: ["yahooSurvey", "ripHistorical"] });
const HOUR = 3600_000;
const cache = new Map<string, { at: number; points: { t: string; close: number }[] }>();

/**
 * GET /api/market/history/:symbol?from=YYYY-MM-DD
 * Daily closes from a date (default: a year back) to today. Cached for an hour.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ symbol: string }> }) {
  try {
    await requireAuth();
    const symbol = (await params).symbol.toUpperCase().replace(/^\$/, "");
    if (!/^[A-Z.^-]{1,12}$/.test(symbol)) return NextResponse.json({ error: "Bad symbol" }, { status: 400 });
    const fromParam = req.nextUrl.searchParams.get("from");
    const from = fromParam && /^\d{4}-\d{2}-\d{2}$/.test(fromParam) ? fromParam : new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
    const key = `${symbol}:${from}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < HOUR) return NextResponse.json({ points: hit.points });

    const chart = (await yf.chart(symbol, { period1: new Date(`${from}T00:00:00Z`), interval: "1d" }, { validateResult: false })) as {
      quotes?: { date: Date | string; close?: number | null }[];
    };
    const points = (chart.quotes ?? [])
      .filter((q) => typeof q.close === "number")
      .map((q) => ({ t: new Date(q.date).toISOString(), close: Math.round((q.close as number) * 100) / 100 }));
    cache.set(key, { at: Date.now(), points });
    return NextResponse.json({ points });
  } catch (error) {
    return handleApiError(error);
  }
}
