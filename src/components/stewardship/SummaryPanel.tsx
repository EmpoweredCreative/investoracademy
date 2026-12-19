"use client";

import { useState } from "react";
import { summarizeMonth, type Totals } from "@/lib/stewardship/plan";
import { formatMoney } from "@/lib/stewardship/money";
import { formatMonth, type Ym } from "@/lib/stewardship/months";
import { useBudget } from "./BudgetContext";

/**
 * The live plan summary for one month. Totals come from the same calculation the
 * server uses, recomputed from the visible lines after every edit.
 */
export function SummaryPanel({ month, layer = "planned" }: { month: Ym; layer?: "planned" | "forecast" }) {
  const { data } = useBudget();
  const [openMobile, setOpenMobile] = useState(false);
  if (!data) return null;
  const s = summarizeMonth(data.lines, data.transactions, month, data.today);
  const t: Totals = s[layer];
  const cur = data.budget.currency;
  const biz = data.budget.kind === "BUSINESS";
  const f = (n: number) => formatMoney(n, { currency: cur });
  const rows: [string, number, string][] = [
    [biz ? "Revenue" : "Income", t.income, "Everything planned to come in this month."],
    ["Spending", t.spending, `Expenses ${f(t.expenses)} + debt payments ${f(t.debtService)}.`],
    ["Surplus before allocations", t.surplusBeforeAllocations, `${biz ? "Revenue" : "Income"} minus spending.`],
    [biz ? "Reserves & reinvestment" : "Savings & investing", t.allocations, "Money you've set aside on purpose. A transfer to savings counts here once, not as spending."],
  ];
  const deficit = t.unallocated < 0;

  const body = (
    <div className="space-y-3">
      <div>
        <p className="text-xs el-muted font-bold">{layer === "planned" ? "Plan" : "Forecast"} for {formatMonth(month)}</p>
        <dl className="mt-2 space-y-2">
          {rows.map(([label, value, how]) => (
            <div key={label}>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-sm">{label}</dt>
                <dd className="el-amount">{f(value)}</dd>
              </div>
              <p className="text-xs el-muted">{how}</p>
            </div>
          ))}
          <div className="pt-2 border-t" style={{ borderColor: "var(--el-line)" }}>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="font-bold">Unallocated</dt>
              <dd className={`el-amount font-bold ${deficit ? "el-loss" : ""}`}>{f(t.unallocated)}</dd>
            </div>
            <p className="text-xs el-muted">Surplus minus {biz ? "reserves and reinvestment" : "savings and investing"}.</p>
          </div>
        </dl>
      </div>
      {deficit && (
        <p className="el-notice text-xs">
          This plan spends and sets aside {f(-t.unallocated)} more than it brings in. That&apos;s allowed. Make sure savings or other cash can cover it.
        </p>
      )}
      {s.unsetLines.length > 0 && (
        <p className="el-notice text-xs">
          {s.unsetLines.length} item{s.unsetLines.length === 1 ? " has" : "s have"} no amount yet, so these totals are incomplete. Empty is different from zero.
        </p>
      )}
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block el-card sticky top-16" aria-label="Plan summary">
        {body}
      </aside>
      {/* Mobile: a compact bar that expands, so it never covers the table. */}
      <div className="lg:hidden sticky bottom-0 z-20 -mx-4 sm:-mx-6 px-4 sm:px-6 py-2 border-t" style={{ background: "var(--el-surface)", borderColor: "var(--el-line)" }}>
        <button className="w-full flex items-center justify-between gap-3 text-sm" aria-expanded={openMobile} onClick={() => setOpenMobile((o) => !o)}>
          <span className="font-bold">Unallocated</span>
          <span className={`el-amount font-bold ${deficit ? "el-loss" : ""}`}>
            {f(t.unallocated)} <span className="el-muted font-normal">{openMobile ? "Hide" : "Details"}</span>
          </span>
        </button>
        {openMobile && <div className="pt-3 max-h-[50vh] overflow-y-auto">{body}</div>}
      </div>
    </>
  );
}
