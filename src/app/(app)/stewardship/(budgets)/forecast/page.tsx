"use client";

/** Forecast: the next six months from the plan, with this month's actuals folded in. */
import { summarizeMonth } from "@/lib/stewardship/plan";
import { formatMoney } from "@/lib/stewardship/money";
import { addMonthsYm, formatDay, formatMonth, monthList } from "@/lib/stewardship/months";
import { cashEventsFrom } from "@/lib/stewardship/cashEvents";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { ErrorBlock, LoadingBlock, Notice } from "@/components/stewardship/ui";

export default function ForecastPage() {
  const { data, error, reload } = useBudget();
  if (error && !data) return <ErrorBlock message={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock rows={8} />;
  const cur = data.budget.currency;
  const f = (n: number, sign = false) => formatMoney(n, { currency: cur, sign });
  const now = data.today.slice(0, 7);
  const months = monthList(now < data.budget.startMonth ? data.budget.startMonth : now, addMonthsYm(now, 5));
  const sums = months.map((m) => summarizeMonth(data.lines, data.transactions, m, data.today));
  const upcoming = cashEventsFrom(data.lines, data.transactions, data.invoices, data.today, 30);
  const unset = sums[0]?.unsetLines.length ?? 0;
  const biz = data.budget.kind === "BUSINESS";

  return (
    <div className="space-y-5">
      <section className="el-card space-y-2">
        <h2 className="el-h2">Next six months</h2>
        <p className="text-xs el-muted">
          This month = actual so far plus what&apos;s still planned (never the full plan on top of what&apos;s already happened). Later months = the plan, including changes you&apos;ve scheduled. One-time items appear only in their month.
        </p>
        {unset > 0 && <Notice>{unset} item{unset === 1 ? " has" : "s have"} no amount yet, so these totals are incomplete.</Notice>}
        <div className="overflow-x-auto">
          <table className="el-table text-sm">
            <thead>
              <tr>
                <th />
                {months.map((m) => (
                  <th key={m} className="num">
                    {formatMonth(m, "short")}
                    {m === now && <span className="block font-normal">forecast</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(
                [
                  [biz ? "Revenue" : "Income", (t) => t.income],
                  ["Expenses", (t) => t.expenses],
                  ["Debt payments", (t) => t.debtService],
                  ["Surplus before allocations", (t) => t.surplusBeforeAllocations],
                  [biz ? "Reserves & reinvestment" : "Savings & investing", (t) => t.allocations],
                  ["Unallocated", (t) => t.unallocated],
                ] as [string, (t: (typeof sums)[number]["planned"]) => number][]
              ).map(([label, get]) => (
                <tr key={label} className={label === "Unallocated" ? "font-bold" : undefined}>
                  <td className="whitespace-nowrap">{label}</td>
                  {sums.map((s) => {
                    const v = get(s.month === now ? s.forecast : s.planned);
                    return (
                      <td key={s.month} className={`num el-amount ${v < 0 && (label === "Unallocated" || label.startsWith("Surplus")) ? "el-loss" : ""}`}>
                        {f(v)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="el-card space-y-2">
        <h2 className="el-h2">Coming up in the next 30 days</h2>
        {upcoming.length === 0 ? (
          <p className="text-sm el-muted">Nothing planned.</p>
        ) : (
          <ul className="text-sm divide-y" style={{ borderColor: "var(--el-line)" }}>
            {upcoming.map((e, i) => (
              <li key={i} className="py-1.5 flex justify-between gap-3">
                <span>
                  <span className="el-num el-muted">{formatDay(e.date)}</span> · {e.label}
                  {e.canBeLate && <span className="el-chip ml-1">expected, not guaranteed</span>}
                </span>
                <span className={`el-amount ${e.amount > 0 ? "el-gain" : ""}`}>{f(e.amount, true)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs el-muted">Dates come from each item&apos;s due day and schedule. Items without a due day are placed on the 1st.</p>
      </section>
    </div>
  );
}
