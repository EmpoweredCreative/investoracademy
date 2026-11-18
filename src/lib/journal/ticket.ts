import { z } from "zod";
import { inferStrategy } from "./strategy";

/** What Claude reads off a thinkorswim (or any broker) order-entry screenshot. */
export const orderTicketSchema = z.object({
  readable: z.boolean().describe("false if this isn't an option order ticket or it can't be read"),
  symbol: z.string().nullable().describe("Underlying symbol, e.g. RUT, SPY, NVDA (no $ prefix)"),
  legs: z
    .array(
      z.object({
        side: z.enum(["BUY", "SELL"]),
        quantity: z.number().describe("Contracts on this leg, positive"),
        callPut: z.enum(["CALL", "PUT"]),
        strike: z.number(),
        expiration: z.string().describe("YYYY-MM-DD; thinkorswim shows e.g. '20 NOV 26' = 2026-11-20"),
      })
    )
    .describe("Every option leg, in the order shown"),
  orderType: z.enum(["NET_CREDIT", "NET_DEBIT", "LIMIT", "MARKET", "OTHER"]).nullable(),
  limitPrice: z.number().nullable().describe("The order's price as shown, a positive number per spread/contract"),
  timeInForce: z.string().nullable().describe("DAY, GTC, …"),
  confidence: z.number().describe("0–1: how sure you are the legs and price are read correctly"),
  unclear: z.array(z.string()).describe("Anything you couldn't read or had to guess"),
});
export type OrderTicket = z.infer<typeof orderTicketSchema>;

export const TICKET_PROMPT = `You read option order-entry screenshots (thinkorswim, Schwab, or similar) for a trader's journal.
Extract exactly what the ticket shows: the underlying, every leg (buy/sell, contracts, call/put, strike, expiration), the order type, the limit price and time in force.
- Expirations: convert to YYYY-MM-DD. thinkorswim writes "20 NOV 26" for 2026-11-20; weekly series may show a root like RUTW or SPXW, but report the underlying (RUT, SPX).
- Sides: "SELL -2" or "-2" is SELL 2; "BUY +2" or "+2" is BUY 2.
- Price: report the limit as a positive number; NET CREDIT vs NET DEBIT goes in orderType.
- Never invent a leg or a price. If something is cut off or ambiguous, leave it out or null and say so in "unclear", and lower the confidence.
- If the image isn't an option order ticket, set readable to false.`;

export interface PlanDraft {
  symbol: string;
  legs: { side: "BUY" | "SELL"; ratio: number; callPut: "CALL" | "PUT"; strike: number; expiration: string }[];
  quantity: number;
  limitPrice: number | null; // + credit, − debit, per unit
  strategyType: string | null;
  confidence: number;
  unclear: string[];
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/**
 * Turn a read ticket into a plan draft: leg contracts become per-unit ratios
 * times the trade's quantity (2/2/2/2 → 2 condors of 1 each), and the limit
 * takes its sign from credit vs debit (+ received, − paid).
 */
export function toPlanDraft(t: OrderTicket): PlanDraft | null {
  if (!t.readable || !t.symbol || !t.legs.length) return null;
  const legs = t.legs.filter((l) => l.quantity > 0 && l.strike > 0 && /^\d{4}-\d{2}-\d{2}$/.test(l.expiration));
  if (!legs.length) return null;
  const quantity = legs.map((l) => Math.round(l.quantity)).reduce((a, b) => gcd(a, b));
  const credit =
    t.orderType === "NET_CREDIT" ? true : t.orderType === "NET_DEBIT" ? false : legs.length === 1 ? legs[0].side === "SELL" : null;
  const limitPrice = t.limitPrice == null || credit == null ? null : (credit ? 1 : -1) * Math.abs(t.limitPrice);
  return {
    symbol: t.symbol.trim().toUpperCase().replace(/^\$/, "").replace(/^(SPX|RUT|NDX|XSP)W$/, "$1"),
    legs: legs.map((l) => ({ side: l.side, ratio: Math.round(l.quantity) / quantity, callPut: l.callPut, strike: l.strike, expiration: l.expiration })),
    quantity,
    limitPrice,
    strategyType: inferStrategy(
      legs.map((l) => ({ callPut: l.callPut, strike: l.strike, short: l.side === "SELL" })),
      new Date(`${legs[0].expiration}T20:00:00Z`),
      0
    ),
    confidence: Math.max(0, Math.min(1, t.confidence)),
    unclear: t.unclear,
  };
}
