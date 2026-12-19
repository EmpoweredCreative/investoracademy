"use client";

/** The non-AI starting point: averages from this budget's own transactions over a chosen period. */
import { useState } from "react";
import { addMonthsYm, formatMonth } from "@/lib/stewardship/months";
import { useBudget } from "./BudgetContext";
import { Notice } from "./ui";

export function HistorySuggest() {
  const { data, run } = useBudget();
  const [span, setSpan] = useState<"3" | "6" | "12" | "custom">("6");
  const lastFull = addMonthsYm((data?.today ?? new Date().toISOString()).slice(0, 7), -1);
  const [from, setFrom] = useState(addMonthsYm(lastFull, -5));
  const [to, setTo] = useState(lastFull);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const count = data.transactions.length;
  const range = span === "custom" ? { from, to } : { from: addMonthsYm(lastFull, -(Number(span) - 1)), to: lastFull };

  const go = async () => {
    setBusy(true);
    setMsg(null);
    const r = await run<{ updated: number; created: number; skipped: number; evidence: number }>("proposal.history", range);
    setBusy(false);
    if (r) {
      setMsg(
        r.evidence === 0
          ? `No activity found between ${formatMonth(range.from)} and ${formatMonth(range.to)}.`
          : `Added Historical average and Suggested amounts from ${formatMonth(range.from)} to ${formatMonth(range.to)}. Your own amounts didn't change; compare them in the table.`
      );
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-sm">
        Suggest a starting budget from {count ? `the ${count} transactions in this budget` : "your history once transactions are imported or synced"}. This uses arithmetic only, no AI, and never changes amounts you&apos;ve entered.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">
          <span className="el-label">Look back</span>
          <select className="el-select compact" value={span} onChange={(e) => setSpan(e.target.value as typeof span)}>
            <option value="3">3 months</option>
            <option value="6">6 months</option>
            <option value="12">12 months</option>
            <option value="custom">Custom range</option>
          </select>
        </label>
        {span === "custom" && (
          <>
            <label className="text-xs">
              <span className="el-label">From</span>
              <input className="el-input compact" type="month" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="text-xs">
              <span className="el-label">To</span>
              <input className="el-input compact" type="month" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          </>
        )}
        <button className="el-btn secondary" disabled={busy || count === 0 || range.from > range.to} onClick={() => void go()}>
          {busy ? "Analyzing…" : "Suggest from history"}
        </button>
      </div>
      {msg && <Notice tone="info">{msg}</Notice>}
    </div>
  );
}
