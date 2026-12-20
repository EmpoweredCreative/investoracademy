"use client";

/**
 * Review a proposal (from Foresight or from bank activity): every change is listed with
 * before → after and its cash impact, can be edited, and is applied only if checked.
 * Changes with a category are grouped under it, the way they'll appear in the budget.
 */
import { useState } from "react";
import type { EvaluatedChange, ProposalDTO } from "@/lib/stewardship/proposals";
import { formatMoney, parseMinor, minorToInput } from "@/lib/stewardship/money";
import { formatMonth } from "@/lib/stewardship/months";
import { groupLabel, type BudgetKind } from "@/lib/stewardship/defaults";
import { ApiError, budgetAction } from "./api";
import { useBudget } from "./BudgetContext";
import { MonthPicker, Notice } from "./ui";

type Edits = Record<string, { amount?: number; startMonth?: string }>;

export function ProposalReview({
  proposal,
  onChange,
  onDone,
  applyLabel = "Apply",
}: {
  proposal: ProposalDTO;
  onChange: (p: ProposalDTO | null) => void;
  onDone: (message: string) => void;
  applyLabel?: string;
}) {
  const { budgetId, run, data } = useBudget();
  const [accepted, setAccepted] = useState<Set<string>>(() => new Set(proposal.changes.filter((c) => !c.blocked).map((c) => c.id)));
  const [edits, setEdits] = useState<Edits>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kind = (data?.budget.kind ?? "PERSONAL") as BudgetKind;

  // A proposal is stale as soon as the budget's revision moves past the one it was made from.
  const stale = proposal.status === "open" && (proposal.stale || (data != null && data.budget.revision !== proposal.baseRevision));

  const recalc = async () => {
    if (!budgetId) return;
    setBusy(true);
    try {
      const r = await budgetAction<{ proposal: ProposalDTO }>(budgetId, "proposal.recalculate", { proposalId: proposal.id });
      onChange(r.proposal);
      setAccepted((a) => new Set([...a].filter((id) => !r.proposal.changes.find((c) => c.id === id)?.blocked)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await run<{ proposal: ProposalDTO; filed?: number }>("proposal.apply", { proposalId: proposal.id, acceptedIds: [...accepted], edits }, { throws: true });
      const filed = r?.filed ? ` ${r.filed} transaction${r.filed === 1 ? "" : "s"} filed under ${r.filed === 1 ? "its line" : "their lines"}.` : "";
      onDone(`Applied ${accepted.size} change${accepted.size === 1 ? "" : "s"}.${filed} Everything else stayed as it was.`);
      onChange(r?.proposal ?? null);
    } catch (e) {
      const err = e as ApiError;
      setError(err.code === "STALE" ? "The budget changed after this was prepared. Recalculate it, review the numbers, then apply." : err.message);
    } finally {
      setBusy(false);
    }
  };

  const decline = async (reject: boolean) => {
    if (budgetId)
      await budgetAction(budgetId, "proposal.cancel", {
        proposalId: proposal.id,
        reject,
      }).catch(() => undefined);
    onChange(null);
    onDone(reject ? "Rejected. Nothing changed." : "Cancelled. Nothing changed.");
  };

  const toggle = (ids: string[], on: boolean) =>
    setAccepted((s) => {
      const n = new Set(s);
      for (const id of ids) {
        if (on) n.add(id);
        else n.delete(id);
      }
      return n;
    });

  // Group by budget group, then category, in the order the budget shows them.
  const sections = sectionize(proposal.changes);
  const selectable = proposal.changes.filter((c) => !c.blocked).map((c) => c.id);
  const totalImpact = proposal.changes.filter((c) => accepted.has(c.id)).reduce((a, c) => a + c.monthlyCashImpact, 0);

  return (
    <div className="space-y-3">
      {proposal.explanation && <p className="text-sm whitespace-pre-line">{proposal.explanation}</p>}
      {stale && (
        <Notice>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>The budget changed after this was prepared. Recalculate before applying.</span>
            <button className="el-btn small secondary" disabled={busy} onClick={() => void recalc()}>
              Recalculate
            </button>
          </div>
        </Notice>
      )}
      {proposal.changes.length === 0 && <Notice tone="info">No changes were proposed.</Notice>}
      {proposal.changes.length > 3 && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span>
            {accepted.size} of {proposal.changes.length} selected
          </span>
          <button className="el-link" onClick={() => toggle(selectable, true)}>
            Select all
          </button>
          <button className="el-link" onClick={() => toggle(selectable, false)}>
            Select none
          </button>
        </div>
      )}
      {sections.map((sec) => (
        <div key={sec.key} className="space-y-2">
          {sec.title && (
            <h3 className="text-sm font-bold flex items-center gap-2">
              {sec.group ? <span className="el-muted font-normal">{groupLabel(sec.group, kind)} ·</span> : null} {sec.title}
            </h3>
          )}
          <ul className="space-y-2">
            {sec.changes.map((c) => (
              <ChangeItem
                key={c.id}
                c={c}
                checked={accepted.has(c.id)}
                edit={edits[c.id] ?? {}}
                onCheck={(on) => toggle([c.id], on)}
                onEdit={(e) => setEdits((x) => ({ ...x, [c.id]: { ...x[c.id], ...e } }))}
              />
            ))}
          </ul>
        </div>
      ))}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        <button className="el-btn" disabled={busy || stale || accepted.size === 0} onClick={() => void apply()}>
          {busy ? "Applying…" : `${applyLabel} ${accepted.size} selected`}
        </button>
        <button className="el-btn secondary" disabled={busy} onClick={() => void decline(true)}>
          Reject all
        </button>
        <button className="el-btn ghost" disabled={busy} onClick={() => void decline(false)}>
          Cancel
        </button>
        {accepted.size > 0 && (
          <span className="text-xs el-muted">
            Monthly cash impact of the selected changes: <span className="el-amount">{formatMoney(totalImpact, { sign: true })}</span>
          </span>
        )}
      </div>
    </div>
  );
}

const GROUP_RANK: Record<string, number> = {
  INCOME: 0,
  EXPENSE: 1,
  DEBT_SERVICE: 2,
  ALLOCATION: 3,
};

function sectionize(changes: EvaluatedChange[]) {
  const hasCategories = changes.some((c) => c.category);
  if (!hasCategories)
    return [
      {
        key: "all",
        title: null as string | null,
        group: null as null | "INCOME" | "EXPENSE" | "DEBT_SERVICE" | "ALLOCATION",
        changes,
      },
    ];
  const map = new Map<
    string,
    {
      key: string;
      title: string | null;
      group: "INCOME" | "EXPENSE" | "DEBT_SERVICE" | "ALLOCATION" | null;
      changes: EvaluatedChange[];
      rank: number;
    }
  >();
  for (const c of changes) {
    const group = c.spec.op === "add_line" ? c.spec.group : null;
    const title = c.spec.op === "mark_transfer" ? "Transfers" : (c.category ?? "Other changes");
    const key = `${group ?? ""}:${title}`;
    const rank = c.spec.op === "mark_transfer" ? 99 : group ? GROUP_RANK[group] : 50;
    const s = map.get(key) ?? { key, title, group, changes: [], rank };
    s.changes.push(c);
    map.set(key, s);
  }
  return [...map.values()].sort((a, b) => a.rank - b.rank);
}

function ChangeItem({
  c,
  checked,
  edit,
  onCheck,
  onEdit,
}: {
  c: EvaluatedChange;
  checked: boolean;
  edit: { amount?: number; startMonth?: string };
  onCheck: (on: boolean) => void;
  onEdit: (e: { amount?: number; startMonth?: string }) => void;
}) {
  const editable = "amount" in c.spec;
  const payees = "payees" in c.spec ? c.spec.payees : undefined;
  return (
    <li className="el-card" style={{ padding: 12 }}>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" disabled={!!c.blocked} checked={checked} onChange={(ev) => onCheck(ev.target.checked)} />
        <span className="flex-1">
          <span className="font-bold block">{c.label}</span>
          {c.spec.op !== "mark_transfer" && (
            <span className="text-sm el-amount block" style={{ textAlign: "left" }}>
              {formatMoney(c.before, { missing: "not set" })} → {formatMoney(edit.amount ?? c.after, { missing: "—" })}
              {c.startMonth ? ` from ${formatMonth(edit.startMonth ?? c.startMonth)}` : ""}
            </span>
          )}
          {c.spec.op !== "mark_transfer" && (
            <span className="text-xs block mt-1">
              Monthly cash impact: <span className="el-amount">{formatMoney(c.monthlyCashImpact, { sign: true })}</span>
            </span>
          )}
          {c.assumption && <span className="text-xs el-muted block">{c.spec.op === "mark_transfer" ? c.assumption : `Why: ${c.assumption}`}</span>}
          {payees && payees.length > 0 && c.spec.op !== "mark_transfer" && (
            <span className="text-xs el-muted block">
              Files transactions from: {payees.slice(0, 6).join(", ")}
              {payees.length > 6 ? ` and ${payees.length - 6} more` : ""}
            </span>
          )}
          {c.warnings.map((w) => (
            <span key={w} className="text-xs block el-notice mt-1" style={{ padding: "4px 8px" }}>
              {w}
            </span>
          ))}
          {c.blocked && <span className="text-xs block el-loss mt-1">{c.blocked}</span>}
        </span>
      </label>
      {editable && !c.blocked && (
        <div className="flex flex-wrap gap-2 mt-2 pl-6">
          <label className="text-xs">
            <span className="el-label">Amount</span>
            <input
              className="el-input compact el-amount"
              style={{ width: 130 }}
              inputMode="decimal"
              defaultValue={minorToInput((c.spec as { amount: number }).amount)}
              onBlur={(ev) => {
                const v = parseMinor(ev.target.value);
                if (v != null) onEdit({ amount: v });
              }}
            />
          </label>
          {c.startMonth && (
            <div className="text-xs">
              <span className="el-label">Starts</span>
              <MonthPicker compact label="Starts" value={edit.startMonth ?? c.startMonth} onChange={(m) => onEdit({ startMonth: m })} />
            </div>
          )}
        </div>
      )}
    </li>
  );
}
