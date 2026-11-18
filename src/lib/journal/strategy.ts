import type { CallPut, StrategyType } from "@prisma/client";

export interface StrategyLeg {
  callPut: CallPut;
  strike: number;
  short: boolean;
}

/** Best-effort strategy label from the legs opened in one order. */
export function inferStrategy(legs: StrategyLeg[], expiration: Date | null, sharesHeld: number): StrategyType | null {
  if (legs.length === 1) {
    const [leg] = legs;
    if (leg.short) return leg.callPut === "CALL" ? (sharesHeld >= 100 ? "COVERED_CALL" : null) : "SHORT_PUT";
    const longDated = expiration ? expiration.getTime() - Date.now() > 270 * 24 * 3600_000 : false;
    if (longDated) return leg.callPut === "CALL" ? "LEAP_CALL" : "LEAP_PUT";
    return null;
  }
  const puts = legs.filter((l) => l.callPut === "PUT");
  const calls = legs.filter((l) => l.callPut === "CALL");
  if (legs.length === 2 && puts.length === 2) {
    const short = puts.find((l) => l.short);
    const long = puts.find((l) => !l.short);
    if (short && long) return short.strike > long.strike ? "BULL_PUT_SPREAD" : "BEAR_PUT_SPREAD";
  }
  if (legs.length === 2 && calls.length === 2) {
    const short = calls.find((l) => l.short);
    const long = calls.find((l) => !l.short);
    if (short && long) return short.strike < long.strike ? "BEAR_CALL_SPREAD" : "BULL_CALL_SPREAD";
  }
  if (legs.length === 2 && puts.length === 1 && calls.length === 1 && legs.every((l) => l.short)) return "SHORT_STRANGLE";
  if (legs.length === 4 && puts.length === 2 && calls.length === 2) {
    const shortPut = puts.find((l) => l.short);
    const shortCall = calls.find((l) => l.short);
    if (shortPut && shortCall) return shortPut.strike === shortCall.strike ? "IRON_BUTTERFLY" : "IRON_CONDOR";
  }
  return null;
}
