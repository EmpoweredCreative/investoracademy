"use client";

/** Step 4: Review & Customize. The plan is the user's; suggestions sit beside it. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { PlanTable } from "@/components/stewardship/PlanTable";
import { SummaryPanel } from "@/components/stewardship/SummaryPanel";
import { ForesightPanel } from "@/components/stewardship/ForesightPanel";
import { ReviewDecisions } from "@/components/stewardship/ReviewDecisions";
import { VersionsDialog } from "@/components/stewardship/VersionsDialog";
import { HistorySuggest } from "@/components/stewardship/HistorySuggest";
import { ActivityRecommendations } from "@/components/stewardship/ActivityRecommendations";
import { EmptyState, ErrorBlock, LoadingBlock, Notice } from "@/components/stewardship/ui";

export default function ReviewPage() {
  const router = useRouter();
  const { data, error, reload, run, budgets, refreshBudgets, save } = useBudget();
  const [foresight, setForesight] = useState(false);
  const [versions, setVersions] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [activating, setActivating] = useState(false);

  if (budgets && budgets.length === 0) return <EmptyState title="No budget yet" body="Create one to get started." action={<Link className="el-btn" href="/stewardship/new">Create Budget</Link>} />;
  if (error && !data) return <ErrorBlock message={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock rows={8} />;

  const active = data.budget.status === "ACTIVE";
  const month = active ? data.today.slice(0, 7) : data.budget.startMonth;

  const saveDraft = async () => {
    const r = await run("version.save", { reason: "saved" });
    if (r) setNote("Draft saved. You can leave and come back to it from the budget picker.");
  };

  const activate = async () => {
    setActivating(true);
    const r = await run("activate", {}, { revision: true });
    setActivating(false);
    if (r) {
      await refreshBudgets();
      router.push("/stewardship");
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="el-h2">Review &amp; Customize</h2>
        <p className="mt-1 max-w-3xl">We’ve prepared a starting point based on your financial information. Make any adjustments you’d like before activating your budget.</p>
      </div>
      {active && (
        <Notice tone="info">
          This budget is active. To change amounts for particular months, use{" "}
          <Link className="el-link" href="/stewardship/budget">
            Budget
          </Link>
          , which asks which months a change applies to.
        </Notice>
      )}
      <ReviewDecisions />

      <div className="flex flex-wrap items-center gap-2">
        {!active && (
          <button className="el-btn secondary" onClick={() => void saveDraft()} disabled={save.state === "saving"}>
            Save as Draft
          </button>
        )}
        <button className="el-btn secondary" onClick={() => setForesight((f) => !f)} aria-expanded={foresight}>
          Ask Foresight
        </button>
        {!active && (
          <button className="el-btn" onClick={() => void activate()} disabled={activating || data.lines.length === 0}>
            {activating ? "Activating…" : "Activate Budget"}
          </button>
        )}
        <button className="el-btn ghost" onClick={() => setVersions(true)}>
          Version history
        </button>
      </div>
      {note && <Notice tone="info">{note}</Notice>}
      {!active && <p className="text-xs el-muted">Activating saves exactly what you see. Nothing is regenerated. You can keep editing afterwards.</p>}
      {foresight && <ForesightPanel onClose={() => setForesight(false)} />}
      <ActivityRecommendations />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px] items-start">
        <div className="space-y-4 min-w-0">
          {data.lines.length === 0 && <Notice tone="info">This budget is blank. Add income, expenses, debt payments and savings below.</Notice>}
          {active ? (
            <PlanTable mode="month" month={month} />
          ) : (
            <PlanTable mode="review" month={month} />
          )}
          {data.transactions.length > 0 && (
            <details className="el-card">
              <summary className="font-bold cursor-pointer">Suggest amounts from your history</summary>
              <div className="mt-3">
                <HistorySuggest />
              </div>
            </details>
          )}
        </div>
        <SummaryPanel month={month} />
      </div>
      <VersionsDialog open={versions} onClose={() => setVersions(false)} />
    </div>
  );
}
