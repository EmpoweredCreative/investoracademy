/**
 * Portfolio allocation for the pie, in two levels. The top splits the account
 * into Core investments (the stocks and funds held), Speculation (open option
 * trades) and Cash. Core investments open into styles: each stock is an Index
 * fund, Growth or Dividend stock, chosen by the person or guessed (broad-market
 * fund → Index, forward yield ≥ 2% → Dividend, anything else → Growth).
 */

/** Stock style. CORE is the index-fund style (the enum predates "Core investments"). */
export type Style = "CORE" | "GROWTH" | "DIVIDEND";
/** Top-level wedge. */
export type Slice = "INVESTMENTS" | "SPECULATION" | "CASH";

export const SLICES: Slice[] = ["INVESTMENTS", "SPECULATION", "CASH"];
export const SLICE_LABEL: Record<Slice, string> = {
  INVESTMENTS: "Core investments",
  SPECULATION: "Speculation",
  CASH: "Cash",
};
export const STYLES: Style[] = ["CORE", "GROWTH", "DIVIDEND"];
export const STYLE_LABEL: Record<Style, string> = {
  CORE: "Index funds",
  GROWTH: "Growth",
  DIVIDEND: "Dividend",
};
/**
 * Fixed categorical slots (light and dark steps validated together in globals.css
 * against every pair of wedges that can sit side by side); color follows the category.
 */
export const STYLE_COLOR: Record<Style, string> = {
  CORE: "var(--pie-index)",
  GROWTH: "var(--pie-growth)",
  DIVIDEND: "var(--pie-dividend)",
};
export const SLICE_COLOR: Record<Slice, string> = {
  INVESTMENTS: "var(--pie-core)",
  SPECULATION: "var(--pie-spec)",
  CASH: "var(--pie-cash)",
};

/** Broad-market index funds: owning the market, not a bet on one company. */
const INDEX_FUNDS = new Set([
  "SPY", "VOO", "IVV", "VTI", "ITOT", "SCHB", "SPLG", "RSP", "QQQ", "QQQM", "DIA", "IWM", "VT", "VXUS", "VEA", "VWO",
  "IEFA", "IEMG", "SCHX", "VV", "MGC", "SPTM", "VTV", "VUG", "IWB", "IWV",
]);
export const DIVIDEND_YIELD = 0.02;

export function autoStyle(symbol: string, yieldPct: number | null): Style {
  if (INDEX_FUNDS.has(symbol.toUpperCase())) return "CORE";
  if (yieldPct != null && yieldPct >= DIVIDEND_YIELD) return "DIVIDEND";
  return "GROWTH";
}

// ── Speculation trades ──

const STRATEGY_LABEL: Record<string, string> = {
  COVERED_CALL: "Covered call",
  SHORT_PUT: "Short put",
  BULL_PUT_SPREAD: "Bull put spread",
  BEAR_CALL_SPREAD: "Bear call spread",
  BULL_CALL_SPREAD: "Bull call spread",
  BEAR_PUT_SPREAD: "Bear put spread",
  IRON_CONDOR: "Iron condor",
  IRON_BUTTERFLY: "Iron butterfly",
  SHORT_STRANGLE: "Short strangle",
  TIME_SPREAD: "Time spread",
  LEAP_CALL: "LEAP call",
  LEAP_PUT: "LEAP put",
};

/** Spreads bought for a debit: the most they can lose is what was paid, not the strike width. */
const DEBIT_SPREADS = new Set(["BULL_CALL_SPREAD", "BEAR_PUT_SPREAD"]);

export interface TradeLeg {
  callPut: "CALL" | "PUT" | null;
  longShort: "LONG" | "SHORT" | null;
  strike: number | null;
  quantity: number;
  expiration: string | null; // ISO
}

/** One open option trade, sized by the capital it ties up. */
export interface SpecTrade {
  id: string; // strategy group id, or the lone leg's id
  symbol: string;
  strategy: string; // "Iron condor"
  legs: string; // "2× 2500/2550P · 3150/3200C"
  expiration: string | null; // earliest leg, ISO
  /** Capital committed: max loss held for a credit trade, premium paid for a debit trade. */
  value: number;
  /** The part of value held back out of cash (credit trades). */
  collateral: number;
  /** Net premium: + received, − paid. */
  premium: number;
  /** A covered call: income on shares already held, not a speculative trade. */
  covered: boolean;
}

export function summarizeTrade({
  id,
  symbol,
  strategyType,
  legs,
  risk,
  premium,
}: {
  id: string;
  symbol: string;
  strategyType: string | null;
  legs: TradeLeg[];
  risk: number;
  premium: number;
}): SpecTrade {
  const one = legs.length === 1 ? legs[0] : null;
  const strategy =
    (strategyType && STRATEGY_LABEL[strategyType]) ??
    (one?.longShort && one.callPut ? `${one.longShort === "LONG" ? "Long" : "Short"} ${one.callPut.toLowerCase()}` : "Option spread");
  const strikes = (cp: "CALL" | "PUT") =>
    legs
      .filter((l) => l.callPut === cp && l.strike != null)
      .map((l) => l.strike!)
      .sort((a, b) => a - b);
  const side = (cp: "CALL" | "PUT") => {
    const s = strikes(cp);
    return s.length ? `${s.map((k) => k.toLocaleString("en-US")).join("/")}${cp === "CALL" ? "C" : "P"}` : null;
  };
  const qty = Math.max(...legs.map((l) => l.quantity), 0);
  const expirations = legs.map((l) => l.expiration).filter((e): e is string => e != null).sort();
  // A debit trade can lose what was paid; a credit trade can lose the reserve the broker holds.
  // A debit spread legged in for a net credit can't lose anything.
  const debitSpread = strategyType != null && DEBIT_SPREADS.has(strategyType);
  const debit = premium < 0 || debitSpread;
  const value = debit ? Math.max(0, -premium) : Math.max(0, risk);
  return {
    id,
    symbol,
    strategy,
    legs: [`${qty}×`, [side("PUT"), side("CALL")].filter(Boolean).join(" · ")].join(" "),
    expiration: expirations[0] ?? null,
    value,
    collateral: debit ? 0 : value,
    premium,
    covered: strategyType === "COVERED_CALL",
  };
}

// ── The pie ──

export interface AllocationHolding {
  underlyingId: string;
  symbol: string;
  value: number;
  style: Style;
}

type Sized = { pctOfAccount: number; pctOfSlice: number };

export interface AllocationSlice {
  key: Slice;
  value: number;
  pct: number; // of the pie total
  /** Core investments: stocks, ordered by style then size. */
  holdings: (AllocationHolding & Sized)[];
  /** Core investments: subtotal per style present. */
  styles: { style: Style; value: number; pctOfAccount: number; pctOfSlice: number }[];
  /** Speculation: open trades, largest first. */
  trades: (SpecTrade & Sized)[];
}

/**
 * Build the pie: Core investments and Cash, the account's real dollars. Speculation
 * has no wedge: option marks swing around zero (credit trades mark near nothing,
 * net-short books go negative), so it's measured by the capital its trades put at
 * risk instead (`atRisk`, drawn as a ring around the pie), with each trade sized
 * against the account. The options' market value is reported alongside; it's the
 * difference between the pie and net liq.
 */
export function buildAllocation(holdings: AllocationHolding[], cash: number, optionValue: number, trades: SpecTrade[]) {
  const stocks = holdings.filter((h) => h.value > 0);
  // Every open trade except covered calls, including any with nothing at risk.
  const spec = trades.filter((t) => !t.covered);
  const stockTotal = stocks.reduce((s, h) => s + h.value, 0);
  const cashValue = Math.max(0, cash);
  const total = stockTotal + cashValue;
  const atRisk = spec.reduce((s, t) => s + t.value, 0);
  const committed = spec.reduce((s, t) => s + t.collateral, 0);
  const share = (v: number, of: number) => (of > 0 ? v / of : 0);

  const slices: AllocationSlice[] = SLICES.map((key) => {
    const value = key === "INVESTMENTS" ? stockTotal : key === "SPECULATION" ? 0 : cashValue;
    return {
      key,
      value,
      pct: share(value, total),
      holdings:
        key === "INVESTMENTS"
          ? [...stocks]
              .sort((a, b) => STYLES.indexOf(a.style) - STYLES.indexOf(b.style) || b.value - a.value)
              .map((h) => ({ ...h, pctOfAccount: share(h.value, total), pctOfSlice: share(h.value, value) }))
          : [],
      styles:
        key === "INVESTMENTS"
          ? STYLES.map((style) => {
              const v = stocks.filter((h) => h.style === style).reduce((s, h) => s + h.value, 0);
              return { style, value: v, pctOfAccount: share(v, total), pctOfSlice: share(v, value) };
            }).filter((s) => s.value > 0)
          : [],
      // Trades split the Speculation group by capital committed; their size is against the whole account.
      trades:
        key === "SPECULATION"
          ? [...spec].sort((a, b) => b.value - a.value).map((t) => ({ ...t, pctOfAccount: share(t.value, total), pctOfSlice: share(t.value, atRisk) }))
          : [],
    };
  }).filter((s) => s.value > 0 || s.trades.length > 0);
  return { total, slices, atRisk, committed, optionValue };
}
