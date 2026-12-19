"use client";

/**
 * The editable plan: one table grouped by income, expenses, debt service and
 * allocations. Used by Review & Customize (the whole plan) and the Budget view (one
 * month, with actuals). Edits save as you go; once a budget is active, amount changes
 * ask which months they apply to so earlier months and actuals stay as they were.
 */
import Link from "next/link";
import { Fragment, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Lock, Plus } from "lucide-react";
import type { LineDTO } from "@/lib/stewardship/service";
import { GROUP_ORDER, lineMonth, plannedFor, type LineGroup, type Schedule } from "@/lib/stewardship/plan";
import { groupLabel, SCHEDULE_LABEL, type BudgetKind } from "@/lib/stewardship/defaults";
import { formatMoney, type Minor } from "@/lib/stewardship/money";
import { addMonthsYm, formatMonth, monthList, type Ym } from "@/lib/stewardship/months";
import { useBudget } from "./BudgetContext";
import { Dialog, Menu, MoneyInput, Notice, TextCommit } from "./ui";

type Mode = "review" | "month";
type Scope = { scope: "all" | "month" | "months" | "forward"; month?: Ym; months?: Ym[] };

const ADD_LABEL: Record<LineGroup, string> = {
  INCOME: "Add income",
  EXPENSE: "Add expense",
  DEBT_SERVICE: "Add debt payment",
  ALLOCATION: "Add savings or investing",
};

export function PlanTable({ mode, month }: { mode: Mode; month: Ym }) {
  const { data, run } = useBudget();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [scopeAsk, setScopeAsk] = useState<{ line: LineDTO; patch: Record<string, unknown>; label: string } | null>(null);
  const [why, setWhy] = useState<LineDTO | null>(null);
  const [merge, setMerge] = useState<LineDTO | null>(null);
  const [move, setMove] = useState<LineDTO | null>(null);
  const amountRefs = useRef<Map<string, HTMLInputElement>>(new Map());

  const budget = data?.budget;
  const lines = useMemo(() => data?.lines ?? [], [data]);
  const txns = useMemo(() => data?.transactions ?? [], [data]);
  const showEvidence = lines.some((l) => l.suggested != null || l.historicalAvg != null);
  const active = budget?.status === "ACTIVE";
  const kind = (budget?.kind ?? "PERSONAL") as BudgetKind;
  const today = data?.today ?? month + "-01";

  const ordered = useMemo(() => GROUP_ORDER.flatMap((g) => lines.filter((l) => l.group === g)), [lines]);
  if (!data || !budget) return null;

  const focusNext = (id: string, dir: 1 | -1) => {
    const i = ordered.findIndex((l) => l.id === id);
    const next = ordered[i + dir];
    if (next) amountRefs.current.get(next.id)?.focus();
  };

  /** Apply a patch to a line, with undo. Amount edits on an active budget ask for scope first. */
  const update = (line: LineDTO, patch: Record<string, unknown>, label: string, scope: Scope = { scope: "all" }) => {
    const before: Record<string, unknown> = {};
    for (const k of Object.keys(patch)) before[k] = (line as unknown as Record<string, unknown>)[k] ?? null;
    let undo: { label: string; run: () => Promise<unknown> } | undefined;
    if (scope.scope === "all") {
      undo = { label, run: () => run("line.update", { lineId: line.id, patch: before, scope: { scope: "all" } }, { revision: true, noReload: true, throws: true }) };
    } else if (scope.scope === "month" && scope.month) {
      const prior = line.overrides?.[scope.month];
      undo = {
        label,
        run: () =>
          prior === undefined
            ? run("line.clearOverride", { lineId: line.id, month: scope.month }, { revision: true, noReload: true, throws: true })
            : run("line.update", { lineId: line.id, patch: { amount: prior }, scope }, { revision: true, noReload: true, throws: true }),
      };
    }
    void run("line.update", { lineId: line.id, patch, scope }, { revision: true, undo });
  };

  const setAmount = (line: LineDTO, v: Minor | null) => {
    if (mode === "month" && active) setScopeAsk({ line, patch: { amount: v }, label: `${line.name} amount` });
    else update(line, { amount: v }, `${line.name} amount`);
  };

  const groups = GROUP_ORDER.map((g) => ({ group: g, rows: lines.filter((l) => l.group === g) }));
  const colCount = mode === "review" ? (showEvidence ? 7 : 4) : 7;

  return (
    <div className="el-card" style={{ padding: 0 }}>
      <div className="overflow-x-auto">
        <table className="el-table" aria-label={mode === "review" ? "Your plan" : `Plan for ${formatMonth(month)}`}>
          <thead>
            <tr>
              <th style={{ width: 28 }}>
                <span className="el-sr">Details</span>
              </th>
              <th>Item</th>
              {mode === "review" ? (
                <>
                  <th className="hidden md:table-cell">How often</th>
                  {showEvidence && <th className="num hidden md:table-cell">Historical average</th>}
                  {showEvidence && <th className="num hidden md:table-cell">Suggested</th>}
                  <th className="num" style={{ minWidth: 130 }}>
                    Your budget
                  </th>
                  {showEvidence && <th className="num hidden md:table-cell">Difference from suggestion</th>}
                </>
              ) : (
                <>
                  <th className="num" style={{ minWidth: 130 }}>
                    Planned
                  </th>
                  <th className="num">Actual</th>
                  <th className="num hidden sm:table-cell">Remaining</th>
                  <th className="num hidden md:table-cell">Forecast</th>
                  <th className="hidden lg:table-cell">Next due</th>
                </>
              )}
              <th style={{ width: 44 }}>
                <span className="el-sr">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {groups.map(({ group, rows }) => (
              <Fragment key={group}>
                <tr className="group-row">
                  <td colSpan={colCount + 1}>{groupLabel(group, kind)}</td>
                </tr>
                {rows.map((line) => {
                  const lm = lineMonth(line, month, txns, today);
                  const planned = plannedFor(line, month);
                  const diff = line.suggested != null && line.amount != null ? line.amount - line.suggested : null;
                  const overridden = line.overrides?.[month] !== undefined;
                  const isOpen = !!open[line.id];
                  return (
                    <Fragment key={line.id}>
                      <tr style={line.included ? undefined : { opacity: 0.6 }}>
                        <td>
                          <button className="el-btn ghost small" style={{ padding: 4 }} aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} details for ${line.name}`} onClick={() => setOpen((o) => ({ ...o, [line.id]: !isOpen }))}>
                            {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          </button>
                        </td>
                        <td style={{ minWidth: 170 }}>
                          <div className="flex items-center gap-1.5">
                            <TextCommit value={line.name} label={`Name of ${line.name}`} onCommit={(v) => update(line, { name: v }, "rename")} />
                            {line.locked && (
                              <span className="el-chip" title="Locked: Foresight and imports won't change it">
                                <Lock size={11} aria-hidden />
                                <span className="el-sr">Locked</span>
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {line.userEdited && (line.suggested != null || line.sourceRef) && <span className="el-chip gold">Edited by you</span>}
                            {!line.included && <span className="el-chip warn">Excluded from totals</span>}
                            {line.amount == null && <span className="el-chip warn">Amount not set</span>}
                            {line.schedule === "ONE_TIME" && <span className="el-chip">One time</span>}
                            {line.effectiveTo && <span className="el-chip">Ends {formatMonth(line.effectiveTo, "short")}</span>}
                            {mode === "month" && overridden && <span className="el-chip orange">Changed for this month</span>}
                            {line.note && <span className="el-chip" title={line.note}>Note</span>}
                          </div>
                        </td>
                        {mode === "review" ? (
                          <>
                            <td className="hidden md:table-cell">
                              <select className="el-select compact" aria-label={`How often ${line.name} happens`} value={line.schedule} onChange={(e) => update(line, { schedule: e.target.value }, "schedule")}>
                                {Object.entries(SCHEDULE_LABEL).map(([k, v]) => (
                                  <option key={k} value={k}>
                                    {v}
                                  </option>
                                ))}
                              </select>
                            </td>
                            {showEvidence && (
                              <td className="num hidden md:table-cell el-amount el-muted">{formatMoney(line.historicalAvg, { currency: budget.currency })}</td>
                            )}
                            {showEvidence && <td className="num hidden md:table-cell el-amount el-muted">{formatMoney(line.suggested, { currency: budget.currency })}</td>}
                            <td className="num">
                              <MoneyInput
                                value={line.amount}
                                label={`Your budget for ${line.name}${line.schedule !== "MONTHLY" ? ` (${SCHEDULE_LABEL[line.schedule as Schedule].toLowerCase()})` : ""}`}
                                onCommit={(v) => setAmount(line, v)}
                                inputRef={(el) => (el ? amountRefs.current.set(line.id, el) : amountRefs.current.delete(line.id))}
                                onKeyNav={(d) => focusNext(line.id, d)}
                              />
                            </td>
                            {showEvidence && (
                              <td className="num hidden md:table-cell">
                                {diff == null ? <span className="el-muted">—</span> : diff === 0 ? <span className="el-muted el-amount">Same</span> : <span className="el-amount">{formatMoney(diff, { currency: budget.currency, sign: true })}</span>}
                              </td>
                            )}
                          </>
                        ) : (
                          <>
                            <td className="num">
                              <MoneyInput
                                value={planned}
                                label={`Planned for ${line.name} in ${formatMonth(month)}`}
                                onCommit={(v) => setAmount(line, v)}
                                inputRef={(el) => (el ? amountRefs.current.set(line.id, el) : amountRefs.current.delete(line.id))}
                                onKeyNav={(d) => focusNext(line.id, d)}
                              />
                            </td>
                            <td className="num">
                              <Link className="el-link el-amount" href={`/stewardship/transactions?line=${line.id}&month=${month}`} aria-label={`${formatMoney(lm.actual)} actual for ${line.name}: see transactions`}>
                                {formatMoney(lm.actual, { currency: budget.currency })}
                              </Link>
                            </td>
                            <td className="num hidden sm:table-cell">
                              {lm.remaining == null ? (
                                <span className="el-muted">—</span>
                              ) : group === "INCOME" ? (
                                <span className="el-amount">{lm.remaining > 0 ? `${formatMoney(lm.remaining)} expected` : lm.remaining < 0 ? `${formatMoney(-lm.remaining)} above plan` : "received"}</span>
                              ) : (
                                <span className={`el-amount ${lm.remaining < 0 ? "el-loss" : ""}`}>{lm.remaining < 0 ? `${formatMoney(-lm.remaining)} over` : `${formatMoney(lm.remaining)} left`}</span>
                              )}
                            </td>
                            <td className="num hidden md:table-cell el-amount">
                              {formatMoney(lm.forecast, { currency: budget.currency })}
                              {lm.forecastIsEstimate && <span className="el-muted text-xs"> est.</span>}
                            </td>
                            <td className="hidden lg:table-cell text-xs el-muted">{lm.upcoming[0] ? new Date(lm.upcoming[0] + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""}</td>
                          </>
                        )}
                        <td>
                          <Menu
                            label={`Actions for ${line.name}`}
                            items={[
                              { label: "Why was this suggested?", hidden: !line.suggestionReason, onSelect: () => setWhy(line) },
                              { label: "Restore suggestion", hidden: line.suggested == null || line.amount === line.suggested, onSelect: () => update(line, { restoreSuggestion: true }, "restore suggestion") },
                              { label: "Mark as one-time", hidden: line.schedule === "ONE_TIME", onSelect: () => update(line, { schedule: "ONE_TIME" }, "mark one-time") },
                              { label: line.included ? "Exclude from totals" : "Include in totals", onSelect: () => update(line, { included: !line.included }, line.included ? "exclude" : "include") },
                              { label: line.locked ? "Unlock (allow AI changes)" : "Lock against AI", onSelect: () => update(line, { locked: !line.locked }, line.locked ? "unlock" : "lock") },
                              { label: line.note ? "Edit note" : "Add note", onSelect: () => setOpen((o) => ({ ...o, [line.id]: true })) },
                              { label: "Merge into…", onSelect: () => setMerge(line) },
                              { label: "Move to…", onSelect: () => setMove(line) },
                              { label: "Move up", hidden: rows[0]?.id === line.id, onSelect: () => reorder(line, rows, -1) },
                              { label: "Move down", hidden: rows[rows.length - 1]?.id === line.id, onSelect: () => reorder(line, rows, 1) },
                              {
                                label: mode === "month" && active ? `Stop from ${formatMonth(month, "short")}` : "Delete",
                                danger: true,
                                onSelect: () =>
                                  void run("line.delete", { lineId: line.id, fromMonth: mode === "month" && active ? month : undefined }, {
                                    revision: true,
                                    undo: mode === "month" && active ? undefined : { label: `delete ${line.name}`, run: () => run("line.undelete", { lineId: line.id }, { noReload: true, throws: true }) },
                                  }),
                              },
                            ]}
                          />
                        </td>
                      </tr>
                      {isOpen && (
                        <tr>
                          <td />
                          <td colSpan={colCount}>
                            <LineDetails line={line} mode={mode} onUpdate={(patch, label) => update(line, patch, label)} showEvidence={showEvidence} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                <tr>
                  <td />
                  <td colSpan={colCount}>
                    <AddLine group={group} label={ADD_LABEL[group]} effectiveFrom={mode === "month" ? month : undefined} />
                  </td>
                </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      <ScopeDialog
        ask={scopeAsk}
        month={month}
        onClose={() => setScopeAsk(null)}
        onApply={(scope) => {
          if (scopeAsk) update(scopeAsk.line, scopeAsk.patch, scopeAsk.label, scope);
          setScopeAsk(null);
        }}
      />
      <Dialog open={!!why} onClose={() => setWhy(null)} title={`Why ${why?.name ?? ""} was suggested`}>
        {why && (
          <div className="space-y-2 text-sm">
            <p>{why.suggestionReason}</p>
            <dl className="grid grid-cols-2 gap-2">
              <dt className="el-muted">Historical average</dt>
              <dd className="el-amount">{formatMoney(why.historicalAvg)}</dd>
              <dt className="el-muted">Suggested</dt>
              <dd className="el-amount">{formatMoney(why.suggested)}</dd>
              <dt className="el-muted">Your budget</dt>
              <dd className="el-amount">{formatMoney(why.amount)}</dd>
            </dl>
            <p className="el-muted text-xs">Suggestions come from your own records. They never change your budget unless you choose Restore suggestion.</p>
          </div>
        )}
      </Dialog>
      <MergeDialog line={merge} lines={lines} onClose={() => setMerge(null)} />
      <MoveDialog line={move} kind={kind} onClose={() => setMove(null)} onMove={(g) => move && update(move, { group: g }, "move")} />
    </div>
  );

  function reorder(line: LineDTO, rows: LineDTO[], dir: 1 | -1) {
    const i = rows.findIndex((r) => r.id === line.id);
    const other = rows[i + dir];
    if (!other) return;
    // Give every row in the group a clean position, then swap the two.
    const order = rows.map((r) => r.id);
    [order[i], order[i + dir]] = [order[i + dir], order[i]];
    order.forEach((id, idx) => {
      const r = rows.find((x) => x.id === id)!;
      if (r.sortOrder !== idx) void run("line.update", { lineId: id, patch: { sortOrder: idx } }, { revision: true, noReload: idx !== order.length - 1 });
    });
  }
}

function LineDetails({ line, mode, onUpdate, showEvidence }: { line: LineDTO; mode: Mode; onUpdate: (patch: Record<string, unknown>, label: string) => void; showEvidence: boolean }) {
  const { run } = useBudget();
  const overrides = Object.entries(line.overrides ?? {}).sort();
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 py-2 text-sm">
      {mode === "month" && (
        <label className="md:hidden">
          <span className="el-label">How often</span>
          <select className="el-select compact" value={line.schedule} onChange={(e) => onUpdate({ schedule: e.target.value }, "schedule")}>
            {Object.entries(SCHEDULE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      )}
      {mode === "review" && (
        <label className="md:hidden">
          <span className="el-label">How often</span>
          <select className="el-select compact" value={line.schedule} onChange={(e) => onUpdate({ schedule: e.target.value }, "schedule")}>
            {Object.entries(SCHEDULE_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      )}
      {showEvidence && (
        <div className="md:hidden">
          <span className="el-label">Historical average · Suggested</span>
          <span className="el-amount">
            {formatMoney(line.historicalAvg)} · {formatMoney(line.suggested)}
          </span>
        </div>
      )}
      {line.schedule === "CUSTOM" && (
        <label>
          <span className="el-label">Every how many months</span>
          <input className="el-input compact" type="number" min={1} max={60} defaultValue={line.intervalMonths ?? 2} onBlur={(e) => onUpdate({ intervalMonths: Math.max(1, Math.min(60, Number(e.target.value) || 1)) }, "interval")} />
        </label>
      )}
      <label>
        <span className="el-label">Day it&apos;s due or paid</span>
        <input className="el-input compact" type="number" min={1} max={31} placeholder="Any day" defaultValue={line.dueDay ?? ""} onBlur={(e) => onUpdate({ dueDay: e.target.value ? Math.max(1, Math.min(31, Number(e.target.value))) : null }, "due day")} />
      </label>
      <label>
        <span className="el-label">Category</span>
        <input className="el-input compact" maxLength={60} defaultValue={line.category ?? ""} onBlur={(e) => e.target.value.trim() !== (line.category ?? "") && onUpdate({ category: e.target.value.trim() || null }, "category")} />
      </label>
      <label>
        <span className="el-label">Starts</span>
        <input className="el-input compact" type="month" defaultValue={line.effectiveFrom} onBlur={(e) => /^\d{4}-\d{2}$/.test(e.target.value) && e.target.value !== line.effectiveFrom && onUpdate({ effectiveFrom: e.target.value }, "start month")} />
      </label>
      <label>
        <span className="el-label">Ends (optional)</span>
        <input className="el-input compact" type="month" defaultValue={line.effectiveTo ?? ""} onBlur={(e) => (e.target.value || null) !== line.effectiveTo && onUpdate({ effectiveTo: e.target.value || null }, "end month")} />
      </label>
      <div>
        <span className="el-label">Target (optional)</span>
        <MoneyInput value={line.target} label={`Target for ${line.name}`} onCommit={(v) => onUpdate({ target: v }, "target")} />
      </div>
      {line.group === "INCOME" && (
        <label>
          <span className="el-label">Expected collection date</span>
          <input className="el-input compact" type="date" defaultValue={line.expectedOn ?? ""} onBlur={(e) => (e.target.value || null) !== line.expectedOn && onUpdate({ expectedOn: e.target.value || null }, "expected date")} />
        </label>
      )}
      <label className="sm:col-span-2">
        <span className="el-label">Note</span>
        <textarea className="el-textarea" rows={2} maxLength={2000} defaultValue={line.note ?? ""} onBlur={(e) => (e.target.value.trim() || null) !== line.note && onUpdate({ note: e.target.value.trim() || null }, "note")} />
      </label>
      <div className="flex flex-col gap-2">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={line.included} onChange={(e) => onUpdate({ included: e.target.checked }, "inclusion")} /> Count in totals
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={line.locked} onChange={(e) => onUpdate({ locked: e.target.checked }, "lock")} /> Lock against AI changes
        </label>
      </div>
      {overrides.length > 0 && (
        <div className="sm:col-span-2 lg:col-span-4">
          <span className="el-label">Months set differently</span>
          <ul className="flex flex-wrap gap-2">
            {overrides.map(([m, v]) => (
              <li key={m} className="el-chip orange">
                {formatMonth(m, "short")}: <span className="el-amount">{formatMoney(v)}</span>
                <button className="el-link text-xs" onClick={() => void run("line.clearOverride", { lineId: line.id, month: m }, { revision: true })} aria-label={`Use the usual amount for ${formatMonth(m)}`}>
                  reset
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function AddLine({ group, label, effectiveFrom }: { group: LineGroup; label: string; effectiveFrom?: Ym }) {
  const { run } = useBudget();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  if (!adding)
    return (
      <button className="el-btn ghost small" onClick={() => setAdding(true)}>
        <Plus size={14} aria-hidden /> {label}
      </button>
    );
  const submit = async () => {
    const n = name.trim();
    if (!n) return setAdding(false);
    const res = await run<{ line: LineDTO }>("line.create", { input: { group, name: n, amount: null, effectiveFrom } }, { revision: true });
    if (res?.line) {
      setName("");
      setAdding(false);
    }
  };
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input className="el-input compact" style={{ maxWidth: 260 }} autoFocus aria-label={`${label}: name`} placeholder="Name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setAdding(false)} />
      <button className="el-btn small" type="submit">
        Add
      </button>
      <button className="el-btn ghost small" type="button" onClick={() => setAdding(false)}>
        Cancel
      </button>
    </form>
  );
}

function ScopeDialog({ ask, month, onClose, onApply }: { ask: { line: LineDTO; patch: Record<string, unknown> } | null; month: Ym; onClose: () => void; onApply: (s: Scope) => void }) {
  const [choice, setChoice] = useState<Scope["scope"]>("month");
  const [picked, setPicked] = useState<Ym[]>([month]);
  const months = monthList(month, addMonthsYm(month, 11));
  const amount = ask?.patch.amount as Minor | null | undefined;
  return (
    <Dialog
      open={!!ask}
      onClose={onClose}
      title={`Change ${ask?.line.name ?? ""} to ${formatMoney(amount ?? null, { missing: "not set" })}`}
      footer={
        <>
          <button className="el-btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="el-btn" disabled={choice === "months" && picked.length === 0} onClick={() => onApply(choice === "months" ? { scope: "months", months: picked } : { scope: choice, month })}>
            Apply
          </button>
        </>
      }
    >
      <fieldset className="space-y-2 text-sm">
        <legend className="el-muted mb-2">Which months should change? Earlier months and recorded actuals stay as they are.</legend>
        {[
          { v: "month", t: `Only ${formatMonth(month)}` },
          { v: "forward", t: `${formatMonth(month)} and every month after` },
          { v: "months", t: "Selected months" },
          { v: "all", t: "Every month, including past months (to correct a mistake)" },
        ].map((o) => (
          <label key={o.v} className="flex items-center gap-2">
            <input type="radio" name="scope" checked={choice === o.v} onChange={() => setChoice(o.v as Scope["scope"])} /> {o.t}
          </label>
        ))}
        {choice === "months" && (
          <div className="grid grid-cols-3 sm:grid-cols-4 gap-1 pl-6">
            {months.map((m) => (
              <label key={m} className="flex items-center gap-1">
                <input type="checkbox" checked={picked.includes(m)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, m] : p.filter((x) => x !== m)))} /> {formatMonth(m, "short")}
              </label>
            ))}
          </div>
        )}
      </fieldset>
    </Dialog>
  );
}

function MergeDialog({ line, lines, onClose }: { line: LineDTO | null; lines: LineDTO[]; onClose: () => void }) {
  const { run } = useBudget();
  const [target, setTarget] = useState("");
  const options = lines.filter((l) => line && l.id !== line.id && l.group === line.group);
  return (
    <Dialog
      open={!!line}
      onClose={onClose}
      title={`Merge ${line?.name ?? ""}`}
      footer={
        <>
          <button className="el-btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="el-btn"
            disabled={!target}
            onClick={() => {
              if (line) void run("line.merge", { sourceId: line.id, targetId: target }, { revision: true });
              onClose();
            }}
          >
            Merge
          </button>
        </>
      }
    >
      {options.length === 0 ? (
        <Notice tone="info">There&apos;s no other item in this group to merge into.</Notice>
      ) : (
        <label className="text-sm block">
          <span className="el-label">Merge into</span>
          <select className="el-select" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Choose an item</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <span className="block el-muted text-xs mt-2">Amounts are added together and its transactions move to the item you choose. You can undo this from version history.</span>
        </label>
      )}
    </Dialog>
  );
}

function MoveDialog({ line, kind, onClose, onMove }: { line: LineDTO | null; kind: BudgetKind; onClose: () => void; onMove: (g: LineGroup) => void }) {
  return (
    <Dialog open={!!line} onClose={onClose} title={`Move ${line?.name ?? ""}`}>
      <div className="flex flex-col gap-2">
        {GROUP_ORDER.filter((g) => g !== line?.group).map((g) => (
          <button
            key={g}
            className="el-btn secondary"
            onClick={() => {
              onMove(g);
              onClose();
            }}
          >
            {groupLabel(g, kind)}
          </button>
        ))}
      </div>
    </Dialog>
  );
}
