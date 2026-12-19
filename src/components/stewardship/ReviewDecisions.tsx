"use client";

/**
 * Items that need a person's decision: ambiguous migrated fields and spreadsheet rows
 * that couldn't be placed. Each shows the original value and the proposed destination;
 * until decided it stays out of confirmed totals.
 */
import { useCallback, useEffect, useState } from "react";
import { formatMoney, parseMinor } from "@/lib/stewardship/money";
import { budgetAction } from "./api";
import { useBudget } from "./BudgetContext";
import { Notice } from "./ui";

interface Item {
  id: string;
  kind: string;
  title: string;
  original: Record<string, unknown>;
  proposed: { options?: string[]; suggestedAmount?: number; held?: string; reason?: string };
}

const OPTION_LABEL: Record<string, string> = {
  "use-gross": "Use the gross amount",
  "enter-take-home": "Enter take-home pay",
  exclude: "Leave it out",
  "keep-both": "Keep both (they're different payments)",
  "same-as-debt": "Same as the debt payment: remove this bill",
};

function show(v: unknown): string {
  if (v == null) return "—";
  if (typeof v === "number") return Number.isInteger(v) && Math.abs(v) >= 100 ? formatMoney(v) : String(v);
  if (typeof v === "object") return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${typeof x === "number" ? formatMoney(x) : String(x)}`).join(", ");
  return String(v);
}

export function ReviewDecisions() {
  const { budgetId, reload, data } = useBudget();
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [amounts, setAmounts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!budgetId) return;
    try {
      setItems((await budgetAction<{ items: Item[] }>(budgetId, "review.list")).items);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [budgetId]);

  const openCount = data?.openReviewItems;
  useEffect(() => {
    if (!budgetId) return;
    budgetAction<{ items: Item[] }>(budgetId, "review.list").then(
      (r) => setItems(r.items),
      (e) => setError(e.message)
    );
  }, [budgetId, openCount]);

  const resolve = async (item: Item, choice: string) => {
    if (!budgetId) return;
    setError(null);
    let amount: number | undefined;
    if (choice === "enter-take-home") {
      const v = parseMinor(amounts[item.id] ?? "");
      if (v == null || v < 0) return setError("Enter the take-home amount first.");
      amount = v;
    }
    try {
      await budgetAction(budgetId, "review.resolve", { itemId: item.id, choice, amount });
      await Promise.all([load(), reload()]);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!items || items.length === 0) return error ? <Notice tone="error">{error}</Notice> : null;
  return (
    <section id="decisions" className="el-card space-y-3" aria-labelledby="decisions-title">
      <div>
        <h2 id="decisions-title" className="el-h2">
          Needs your decision ({items.length})
        </h2>
        <p className="text-sm el-muted">These are kept out of totals until you choose, so totals are incomplete for now. You can come back to them any time.</p>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <ul className="space-y-2">
        {items.map((it) => {
          const options = it.proposed.options ?? [];
          const original = Object.entries(it.original ?? {}).filter(([k]) => !["ref", "sheet", "row", "type", "flags", "disposition"].includes(k));
          return (
            <li key={it.id} className="border rounded-xl p-3 space-y-2" style={{ borderColor: "var(--el-line)" }}>
              <p className="font-bold text-sm">{it.title}</p>
              <dl className="grid sm:grid-cols-[160px_1fr] gap-x-3 gap-y-1 text-xs">
                {original.slice(0, 8).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="el-muted">{k}</dt>
                    <dd>{show(v)}</dd>
                  </div>
                ))}
                {(it.proposed.reason || it.proposed.held) && (
                  <div className="contents">
                    <dt className="el-muted">Why it&apos;s here</dt>
                    <dd>{it.proposed.reason ?? it.proposed.held}</dd>
                  </div>
                )}
              </dl>
              <div className="flex flex-wrap items-center gap-2">
                {options.map((o) =>
                  o === "enter-take-home" ? (
                    <span key={o} className="inline-flex items-center gap-1">
                      <input className="el-input compact el-amount" style={{ width: 120 }} aria-label="Take-home amount per paycheck" placeholder="Take-home" value={amounts[it.id] ?? ""} onChange={(e) => setAmounts((a) => ({ ...a, [it.id]: e.target.value }))} />
                      <button className="el-btn small" onClick={() => void resolve(it, o)}>
                        {OPTION_LABEL[o]}
                      </button>
                    </span>
                  ) : (
                    <button key={o} className="el-btn small secondary" onClick={() => void resolve(it, o)}>
                      {OPTION_LABEL[o] ?? o}
                      {o === "use-gross" && it.proposed.suggestedAmount != null ? ` (${formatMoney(it.proposed.suggestedAmount)})` : ""}
                    </button>
                  )
                )}
                {options.length === 0 && (
                  <button className="el-btn small secondary" onClick={() => void resolve(it, "resolved")}>
                    I&apos;ve handled this
                  </button>
                )}
                <button className="el-btn small ghost" onClick={() => void resolve(it, "dismiss")}>
                  Dismiss
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
