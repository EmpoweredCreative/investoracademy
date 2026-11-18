import { NextRequest, NextResponse } from "next/server";
import { requireAuth, handleApiError } from "@/lib/api-helpers";

/** Public logo sources, tried in order. Both serve transparent PNGs by ticker. */
const SOURCES = [
  (s: string) => `https://financialmodelingprep.com/image-stock/${s}.png`,
  (s: string) => `https://assets.parqet.com/logos/symbol/${s}?format=png`,
];

// Logos rarely change: keep them for the life of the server (null = none found).
const cache = new Map<string, { body: ArrayBuffer; type: string } | null>();

async function fetchLogo(symbol: string) {
  for (const source of SOURCES) {
    try {
      const res = await fetch(source(symbol), { signal: AbortSignal.timeout(6000) });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !type.startsWith("image/")) continue;
      const body = await res.arrayBuffer();
      if (body.byteLength > 200) return { body, type };
    } catch {
      // try the next source
    }
  }
  return null;
}

/**
 * GET /api/market/logo/:symbol
 * A company's logo, proxied so the page can read its colors. 404 when none is found.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ symbol: string }> }) {
  try {
    await requireAuth();
    const symbol = (await params).symbol.toUpperCase().replace(/^\$/, "");
    if (!/^[A-Z.]{1,10}$/.test(symbol)) return NextResponse.json({ error: "Bad symbol" }, { status: 400 });
    if (!cache.has(symbol)) cache.set(symbol, await fetchLogo(symbol));
    const logo = cache.get(symbol);
    if (!logo) return new NextResponse(null, { status: 404, headers: { "Cache-Control": "private, max-age=3600" } });
    return new NextResponse(logo.body, {
      headers: { "Content-Type": logo.type, "Cache-Control": "private, max-age=604800" },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
