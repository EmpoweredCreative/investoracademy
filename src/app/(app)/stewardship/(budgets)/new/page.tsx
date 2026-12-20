"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Briefcase, Home } from "lucide-react";
import { KIND_COPY, type BudgetKind } from "@/lib/stewardship/defaults";
import { parseMinor } from "@/lib/stewardship/money";
import type { BudgetDTO } from "@/lib/stewardship/service";
import { request } from "@/components/stewardship/api";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { MonthPicker, Notice } from "@/components/stewardship/ui";

const thisMonth = () => new Date().toLocaleDateString("en-CA").slice(0, 7);

/** Step 1 of setup. The budget is saved as a draft as soon as this form is submitted. */
export default function CreateBudgetPage() {
  const router = useRouter();
  const { refreshBudgets, select } = useBudget();
  const [kind, setKind] = useState<BudgetKind | null>(null);
  const [name, setName] = useState("");
  const [month, setMonth] = useState(thisMonth);
  const [estimate, setEstimate] = useState("");
  const [start, setStart] = useState<"guided" | "blank">("guided");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const estimateValue = estimate.trim() ? parseMinor(estimate) : null;
  const estimateInvalid = estimate.trim() !== "" && (estimateValue == null || estimateValue < 0);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kind || estimateInvalid) return;
    setBusy(true);
    setError(null);
    try {
      const { budget } = await request<{ budget: BudgetDTO }>("/api/stewardship/budgets", {
        method: "POST",
        body: JSON.stringify({ kind, name: name.trim() || KIND_COPY[kind].title, startMonth: month, estimatedIncome: estimateValue, start }),
      });
      await refreshBudgets();
      select(budget.id);
      router.push("/stewardship/setup");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="max-w-3xl space-y-6">
      <fieldset>
        <legend className="el-h2 mb-1">What kind of budget?</legend>
        <p className="text-sm el-muted mb-3">You can keep as many budgets as you like, personal and business side by side.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {(["PERSONAL", "BUSINESS"] as BudgetKind[]).map((k) => {
            const Icon = k === "PERSONAL" ? Home : Briefcase;
            const selected = kind === k;
            return (
              <label key={k} className="el-card cursor-pointer block" style={selected ? { borderColor: "var(--el-action)", boxShadow: "0 0 0 2px var(--el-action)" } : undefined}>
                <input
                  type="radio"
                  name="kind"
                  className="el-sr"
                  checked={selected}
                  onChange={() => {
                    setKind(k);
                    if (!name || name === KIND_COPY[k === "PERSONAL" ? "BUSINESS" : "PERSONAL"].title) setName(KIND_COPY[k].title);
                  }}
                />
                <span className="flex items-center gap-2 font-bold">
                  <Icon size={18} aria-hidden style={{ color: "var(--el-sage)" }} /> {KIND_COPY[k].title}
                </span>
                <span className="block text-sm el-muted mt-1">{KIND_COPY[k].body}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {kind && (
        <div className="el-card space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label>
              <span className="el-label">Name</span>
              <input className="el-input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <div>
              <span className="el-label" id="start-month-label">
                Starting month
              </span>
              <MonthPicker value={month} onChange={setMonth} labelledBy="start-month-label" />
            </div>
            <label className="sm:col-span-2">
              <span className="el-label">Estimated monthly {kind === "BUSINESS" ? "revenue" : "take-home income"} (optional)</span>
              <input
                className="el-input el-amount"
                style={{ maxWidth: 240, textAlign: "left" }}
                inputMode="decimal"
                placeholder="You can add this later"
                aria-invalid={estimateInvalid || undefined}
                value={estimate}
                onChange={(e) => setEstimate(e.target.value)}
              />
              {estimateInvalid && <span className="block text-xs el-loss mt-1">Use a number like 7500 or 7,500.00</span>}
            </label>
          </div>
          <fieldset>
            <legend className="el-label">Start with</legend>
            <div className="flex flex-col gap-2 text-sm">
              <label className="flex items-start gap-2">
                <input type="radio" name="start" checked={start === "guided"} onChange={() => setStart("guided")} className="mt-1" />
                <span>
                  <b>Suggested categories</b>
                  <span className="block el-muted">
                    {kind === "BUSINESS"
                      ? "Recurring revenue, projects, payroll, contractors, software, marketing, taxes, reserves and reinvestment."
                      : "Salary, side income, housing, groceries, giving, debt payments, emergency savings and investing."}{" "}
                    Rename, reorder, merge or remove any of them.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" name="start" checked={start === "blank"} onChange={() => setStart("blank")} className="mt-1" />
                <span>
                  <b>A blank budget</b>
                  <span className="block el-muted">Add only what you need.</span>
                </span>
              </label>
            </div>
          </fieldset>
          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex flex-wrap gap-2">
            <button className="el-btn" type="submit" disabled={busy || estimateInvalid}>
              {busy ? "Creating…" : "Create draft and continue"}
            </button>
            <button className="el-btn ghost" type="button" onClick={() => router.back()}>
              Back
            </button>
          </div>
          <p className="text-xs el-muted">Your draft is saved as soon as you continue. You can leave and pick it up later from the budget picker.</p>
        </div>
      )}
    </form>
  );
}
