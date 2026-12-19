"use client";

/** The main working view: one month of the plan with actuals, remaining and forecast. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { carryoverFor, summarizeMonth } from "@/lib/stewardship/plan";
import { formatMoney, sum } from "@/lib/stewardship/money";
import { formatDay, formatMonth } from "@/lib/stewardship/months";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { PlanTable } from "@/components/stewardship/PlanTable";
import { SummaryPanel } from "@/components/stewardship/SummaryPanel";
import { ForesightPanel } from "@/components/stewardship/ForesightPanel";
import { EmptyState, ErrorBlock, LoadingBlock, MonthSelect } from "@/components/stewardship/ui";

export default function BudgetView() {
  const router = useRouter();
  const { data, error, reload, month, setMonth, budgets } = useBudget();
  const [layer, setLayer] = useState<"planned" | "forecast">("planned");
  const [foresight, setForesight] = useState(false);
  const draft = data?.budget.status === "DRAFT";
  useEffect(() => {
    if (draft) router.replace("/stewardship/review");
  }, [draft, router]);

  if (budgets && budgets.length === 0) return <EmptyState title="No budget yet" body="Create a personal or business budget in a few minutes. No uploads or connections needed." action={<Link className="el-btn" href="/stewardship/new">Create Budget</Link>} />;
  if (error && !data) return <ErrorBlock message={error} onRetry={() => void reload()} />;
  if (!data || draft) return <LoadingBlock rows={8} />;

  const s = summarizeMonth(data.lines, data.transactions, month, data.today);
  const cur = data.budget.currency;
  const isPast = month < data.today.slice(0, 7);
  const isFuture = month > data.today.slice(0, 7);
  const carry = data.budget.carryover ? sum(data.lines.filter((l) => l.group === "EXPENSE" || l.group === "DEBT_SERVICE").map((l) => carryoverFor(l, month, data.transactions, data.budget.startMonth))) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <MonthSelect month={month} onChange={setMonth} min={data.budget.startMonth} />
          <p className="text-xs el-muted mt-1">
            {formatMonth(month)} · {isPast ? "month closed" : isFuture ? "not started yet" : `as of ${formatDay(data.today)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <div role="group" aria-label="Summary shows" className="inline-flex rounded-[10px] border" style={{ borderColor: "var(--el-border)" }}>
            {(["planned", "forecast"] as const).map((l) => (
              <button key={l} className={`el-btn small ${layer === l ? "" : "ghost"}`} aria-pressed={layer === l} onClick={() => setLayer(l)}>
                {l === "planned" ? "Plan" : "Forecast"}
              </button>
            ))}
          </div>
          <button className="el-btn secondary small" onClick={() => setForesight((f) => !f)} aria-expanded={foresight}>
            Ask Foresight
          </button>
        </div>
      </div>

      {!isFuture && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="el-card" style={{ padding: 14 }}>
            <p className="text-xs el-muted font-bold">Spending left this month</p>
            <p className="text-lg el-num">{formatMoney(s.spendingLeft, { currency: cur })}</p>
            <p className="text-xs el-muted">Planned expenses and debt payments not yet seen. Overspent items count as zero here.</p>
          </div>
          <div className="el-card" style={{ padding: 14 }}>
            <p className="text-xs el-muted font-bold">{data.budget.kind === "BUSINESS" ? "Revenue" : "Income"} still expected</p>
            <p className="text-lg el-num">{formatMoney(s.incomeStillExpected, { currency: cur })}</p>
            <p className="text-xs el-muted">Planned but not received yet. Not guaranteed until it arrives.</p>
          </div>
          <div className="el-card" style={{ padding: 14 }}>
            <p className="text-xs el-muted font-bold">Not assigned to a budget item</p>
            <p className="text-lg el-num">
              {formatMoney(s.unclassifiedOut, { currency: cur })} out · {formatMoney(s.unclassifiedIn, { currency: cur })} in
            </p>
            <Link className="el-link text-xs" href={`/stewardship/transactions?line=none&month=${month}`}>
              Classify transactions
            </Link>
          </div>
        </div>
      )}
      {data.budget.carryover && carry !== 0 && (
        <p className="text-sm el-info">
          Carryover is on: {carry > 0 ? `${formatMoney(carry)} unused` : `${formatMoney(-carry)} overspent`} from earlier months {carry > 0 ? "adds to" : "comes out of"} what&apos;s available this month.
        </p>
      )}
      {foresight && <ForesightPanel onClose={() => setForesight(false)} />}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px] items-start">
        <div className="min-w-0 space-y-2">
          <PlanTable mode="month" month={month} />
          <p className="text-xs el-muted">
            Forecast is what&apos;s happened so far plus what&apos;s still planned, never the full plan on top of amounts already spent. Changing an amount asks which months it applies to; earlier months and recorded actuals stay as they were.
          </p>
        </div>
        <SummaryPanel month={month} layer={layer} />
      </div>
    </div>
  );
}
