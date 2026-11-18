export const STRATEGY_TYPE_LABELS: Record<string, string> = {
  BULL_PUT_SPREAD: "Bull Put Spread",
  BEAR_CALL_SPREAD: "Bear Call Spread",
  BULL_CALL_SPREAD: "Bull Call Spread",
  BEAR_PUT_SPREAD: "Bear Put Spread",
  IRON_CONDOR: "Iron Condor",
  IRON_BUTTERFLY: "Iron Butterfly",
  SHORT_STRANGLE: "Short Strangle",
  TIME_SPREAD: "Time Spread",
  COVERED_CALL: "Covered Call",
  SHORT_PUT: "Short Put",
  LEAP_CALL: "LEAP Call",
  LEAP_PUT: "LEAP Put",
};

export type AttachmentKind = "ORDER_ENTRY" | "ENTRY_CHART" | "EXIT_CHART" | "ADJUSTMENT" | "OTHER";
export type NoteKind = "ENTRY" | "ADJUSTMENT" | "EXIT" | "REVIEW" | "NOTE";

export const ATTACHMENT_LABEL: Record<AttachmentKind, string> = {
  ORDER_ENTRY: "Order entry",
  ENTRY_CHART: "Chart at entry",
  EXIT_CHART: "Chart at exit",
  ADJUSTMENT: "Adjustments",
  OTHER: "Other screenshots",
};

export const NOTE_LABEL: Record<NoteKind, string> = {
  ENTRY: "Entry",
  ADJUSTMENT: "Adjustment",
  EXIT: "Exit",
  REVIEW: "Review",
  NOTE: "Note",
};
