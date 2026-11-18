import type { LongShort, StrategyType, WheelCategory } from "@prisma/client";

/**
 * Strategies whose premium is wheel income on a core stock. Spreads count both
 * legs, so a credit spread adds its net credit. Everything else on a core stock
 * (long options, debit spreads, condors, butterflies, calendars) is speculation.
 */
export const WHEEL_STRATEGIES: ReadonlySet<StrategyType> = new Set<StrategyType>([
  "COVERED_CALL",
  "SHORT_PUT",
  "BULL_PUT_SPREAD",
  "BEAR_CALL_SPREAD",
  "SHORT_STRANGLE",
]);

/** Is a trade of this shape wheel income (when its stock is core)? */
export function isWheelShape(strategyType: StrategyType | null, legCount: number, short: boolean): boolean {
  if (strategyType) return WHEEL_STRATEGIES.has(strategyType);
  // An unlabeled single short option is a naked call or put, whatever the shares held.
  return legCount === 1 && short;
}

/**
 * The bucket a multi-leg order belongs to by its shape alone: wheel shapes follow
 * their stock (null), anything else is speculation even on a core stock.
 */
export function shapeOverride(strategyType: StrategyType | null): "SPECULATION" | null {
  return strategyType && WHEEL_STRATEGIES.has(strategyType) ? null : "SPECULATION";
}

/** Does this closed option leg count as wheel income? */
export function countsAsWheelIncome(leg: {
  longShort: LongShort | null;
  strategyType: StrategyType | null;
  grouped: boolean;
  wheelCategoryOverride: WheelCategory | null;
  stockCategory: WheelCategory | null;
}): boolean {
  const category = leg.wheelCategoryOverride ?? leg.stockCategory;
  if (category !== "CORE") return false;
  return isWheelShape(leg.strategyType, leg.grouped ? 2 : 1, leg.longShort === "SHORT");
}
