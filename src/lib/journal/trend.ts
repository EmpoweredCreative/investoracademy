import { SECTORS } from "@/lib/marketRoutineSymbols";

export type Bias = "BULLISH" | "BEARISH" | "NEUTRAL";

/** Yahoo's sector names → the SPDR sector ETFs the daily routine tracks. */
const SECTOR_ETF: Record<string, string> = {
  "Basic Materials": "XLB",
  "Communication Services": "XLC",
  Energy: "XLE",
  "Financial Services": "XLF",
  Industrials: "XLI",
  Technology: "XLK",
  "Consumer Defensive": "XLP",
  Utilities: "XLU",
  Healthcare: "XLV",
  "Consumer Cyclical": "XLY",
  "Real Estate": "XLRE",
};

/** Indexes and broad-market funds trade with the market, not a sector: the routine's index ETF stands in. */
const MARKET_ETF: Record<string, string> = {
  SPX: "SPY",
  XSP: "SPY",
  SPY: "SPY",
  VOO: "SPY",
  IVV: "SPY",
  RSP: "RSP",
  NDX: "QQQ",
  QQQ: "QQQ",
  QQQM: "QQQ",
  RUT: "IWM",
  MRUT: "IWM",
  IWM: "IWM",
  DJX: "DIA",
  DIA: "DIA",
};

export interface SectorInfo {
  etf: string; // XLI, or IWM for a Russell trade
  name: string; // "Industrials", or "Russell 2000"
  kind: "SECTOR" | "MARKET";
}

const INDEX_NAMES: Record<string, string> = { SPY: "S&P 500", RSP: "S&P Equal Weight", QQQ: "Nasdaq 100", IWM: "Russell 2000", DIA: "Dow Jones" };

/** A sector ETF itself, or an index/broad fund, needs no lookup. */
export function knownSector(symbol: string): SectorInfo | null {
  const s = symbol.toUpperCase().replace(/^\$/, "");
  const sector = SECTORS.find((x) => x.symbol === s);
  if (sector) return { etf: sector.symbol, name: sector.name, kind: "SECTOR" };
  const market = MARKET_ETF[s];
  return market ? { etf: market, name: INDEX_NAMES[market] ?? market, kind: "MARKET" } : null;
}

/** Yahoo's sector name (from a company profile) → its sector ETF. */
export function sectorFromName(sector: string | null | undefined): SectorInfo | null {
  const etf = sector ? SECTOR_ETF[sector] : undefined;
  if (!etf) return null;
  return { etf, name: SECTORS.find((x) => x.symbol === etf)?.name ?? sector!, kind: "SECTOR" };
}

/** Every ETF you can pick by hand when a symbol's sector isn't known. */
export const TREND_ETFS = [
  ...SECTORS.map((s) => ({ etf: s.symbol, name: s.name, kind: "SECTOR" as const })),
  ...Object.entries(INDEX_NAMES).map(([etf, name]) => ({ etf, name, kind: "MARKET" as const })),
];

/** Which way a strategy wants the underlying to go. */
export function tradeDirection(strategyType: string | null, legs: { side: "BUY" | "SELL"; callPut: "CALL" | "PUT" }[]): Bias {
  switch (strategyType) {
    case "SHORT_PUT":
    case "BULL_PUT_SPREAD":
    case "BULL_CALL_SPREAD":
    case "COVERED_CALL":
    case "LEAP_CALL":
      return "BULLISH";
    case "BEAR_CALL_SPREAD":
    case "BEAR_PUT_SPREAD":
    case "LEAP_PUT":
      return "BEARISH";
    case "IRON_CONDOR":
    case "IRON_BUTTERFLY":
    case "SHORT_STRANGLE":
    case "TIME_SPREAD":
      return "NEUTRAL";
  }
  // A single option without a named strategy: long call / short put lean bullish, long put / short call bearish.
  if (legs.length === 1) {
    const [l] = legs;
    return (l.callPut === "CALL") === (l.side === "BUY") ? "BULLISH" : "BEARISH";
  }
  return "NEUTRAL";
}

export type Alignment = "WITH" | "AGAINST" | "NEUTRAL";

/** Is the trade going with the sector's trend? A neutral trade or a neutral sector is neither. */
export function trendAlignment(trade: Bias, sector: Bias): Alignment {
  if (trade === "NEUTRAL" || sector === "NEUTRAL") return "NEUTRAL";
  return trade === sector ? "WITH" : "AGAINST";
}
