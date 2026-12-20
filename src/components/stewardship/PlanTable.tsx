"use client";

/**
 * The editable plan: one table grouped by income, expenses, debt service and
 * allocations. Used by Review & Customize (the whole plan) and the Budget view (one
 * month, with actuals). Edits save as you go; once a budget is active, amount changes
 * ask which months they apply to so earlier months and actuals stay as they were.
 */
import Link from "next/link";
import { Fragment, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Lock, Plus } from "lucide-react";
import type { LineDTO } from "@/lib/stewardship/service";
import type { DebtDTO } from "@/lib/stewardship/debts";
import { DEBT_TYPE_OPTIONS, labelOf } from "@/lib/foundation/labels";
import { GROUP_ORDER, lineMonth, monthlyEquivalent, nextDue, plannedFor, type LineGroup, type Schedule } from "@/lib/stewardship/plan";
import { groupLabel, SCHEDULE_LABEL, type BudgetKind } from "@/lib/stewardship/defaults";
import { formatMoney, type Minor } from "@/lib/stewardship/money";
import { addMonthsYm, formatDay, formatMonth, monthList, type Ym } from "@/lib/stewardship/months";
import { useBudget } from "./BudgetContext";
import { Dialog, Menu, MoneyInput, MonthPicker, Notice, TextCommit } from "./ui";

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
  // Categories start collapsed: the subtotals give the overview; open one to see its items.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const isClosed = (key: string) => collapsed[key] ?? true;
  const [addingTo, setAddingTo] = useState<string | null>(null);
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

  const groups = useMemo(() => GROUP_ORDER.map((g) => ({ group: g, cats: categorize(lines.filter((l) => l.group === g)) })), [lines]);
  // Keyboard order follows what's on screen: groups, then categories, skipping collapsed ones.
  const ordered = useMemo(
    () => groups.flatMap(({ group, cats }) => cats.flatMap((c) => (c.flat || !(collapsed[`${group}:${c.key}`] ?? true) ? c.rows : []))),
    [groups, collapsed]
  );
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

  const renameCategory = (group: LineGroup, from: string, to: string) => {
    void run("category.rename", { group, from, to }, { revision: true, undo: { label: `rename ${from}`, run: () => run("category.rename", { group, from: to, to: from }, { revision: true, noReload: true, throws: true }) } });
  };

  const colCount = mode === "review" ? (showEvidence ? 7 : 4) : 7;
  const fmt = (v: Minor | null) => formatMoney(v, { currency: budget.currency });

  const renderLine = (line: LineDTO, siblings: LineDTO[], group: LineGroup, nested: boolean, catKey: string, catName: string | null) => {
    const lm = lineMonth(line, month, txns, today);
    const planned = plannedFor(line, month);
    const diff = line.suggested != null && line.amount != null ? line.amount - line.suggested : null;
    const overridden = line.overrides?.[month] !== undefined;
    const isOpen = !!open[line.id];
    // A category shown as a single row (e.g. "Groceries") can still take line items.
    const itemCategory = catName ?? line.name;
    const addKey = nested ? null : `${group}:${catKey || line.id}`;
    return (
      <Fragment key={line.id}>
        <tr style={line.included ? undefined : { opacity: 0.6 }}>
          <td>
            <button className="el-btn ghost small" style={{ padding: 4 }} aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} details for ${line.name}`} onClick={() => setOpen((o) => ({ ...o, [line.id]: !isOpen }))}>
              {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          </td>
          <td style={{ minWidth: 170, paddingLeft: nested ? 28 : undefined }}>
            <div className="flex items-center gap-1.5">
              <TextCommit value={line.name} label={`Name of ${line.name}${catName ? ` in ${catName}` : ""}`} onCommit={(v) => update(line, { name: v }, "rename")} />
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
              {line.included && line.fromSavings && <FromSavingsChip line={line} today={today} />}
              {line.debtId && <DebtChip debt={data.debts.find((d) => d.id === line.debtId)} />}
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
              {showEvidence && <td className="num hidden md:table-cell el-amount el-muted">{fmt(line.historicalAvg)}</td>}
              {showEvidence && <td className="num hidden md:table-cell el-amount el-muted">{fmt(line.suggested)}</td>}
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
                  {fmt(lm.actual)}
                </Link>
              </td>
              <td className="num hidden sm:table-cell">
                <Remaining value={lm.remaining} income={group === "INCOME"} />
              </td>
              <td className="num hidden md:table-cell el-amount">
                {fmt(lm.forecast)}
                {lm.forecastIsEstimate && <span className="el-muted text-xs"> est.</span>}
              </td>
              <td className="hidden lg:table-cell text-xs el-muted">{lm.upcoming[0] ? new Date(lm.upcoming[0] + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""}</td>
            </>
          )}
          <td>
            <Menu
              label={`Actions for ${line.name}`}
              items={[
                { label: `Add a line item under ${itemCategory}`, hidden: !addKey, onSelect: () => setAddingTo(addKey) },
                { label: "Why was this suggested?", hidden: !line.suggestionReason, onSelect: () => setWhy(line) },
                { label: "Restore suggestion", hidden: line.suggested == null || line.amount === line.suggested, onSelect: () => update(line, { restoreSuggestion: true }, "restore suggestion") },
                { label: "Mark as one-time", hidden: line.schedule === "ONE_TIME", onSelect: () => update(line, { schedule: "ONE_TIME" }, "mark one-time") },
                { label: line.fromSavings ? "Pay from the monthly budget" : "Paid from savings", onSelect: () => update(line, { fromSavings: !line.fromSavings }, line.fromSavings ? "pay from budget" : "paid from savings") },
                { label: line.included ? "Exclude from totals" : "Include in totals", onSelect: () => update(line, { included: !line.included }, line.included ? "exclude" : "include") },
                { label: line.locked ? "Unlock (allow AI changes)" : "Lock against AI", onSelect: () => update(line, { locked: !line.locked }, line.locked ? "unlock" : "lock") },
                { label: line.note ? "Edit note" : "Add note", onSelect: () => setOpen((o) => ({ ...o, [line.id]: true })) },
                { label: "Merge into…", onSelect: () => setMerge(line) },
                { label: "Move to…", onSelect: () => setMove(line) },
                { label: "Move up", hidden: siblings.length < 2 || siblings[0]?.id === line.id, onSelect: () => swap(line, siblings, -1) },
                { label: "Move down", hidden: siblings.length < 2 || siblings[siblings.length - 1]?.id === line.id, onSelect: () => swap(line, siblings, 1) },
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
              <LineDetails line={line} mode={mode} categories={categoryNames(lines, group)} onUpdate={(patch, label) => update(line, patch, label)} showEvidence={showEvidence} />
            </td>
          </tr>
        )}
        {addKey && addingTo === addKey && (
          <tr>
            <td />
            <td colSpan={colCount} style={{ paddingLeft: 28 }}>
              <AddLine group={group} label={`Add a line item under ${itemCategory}`} fixedCategory={itemCategory} convert={catName ? undefined : line} startOpen onDone={() => setAddingTo(null)} effectiveFrom={mode === "month" ? month : undefined} />
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  /** A category heading with subtotals for the items under it. */
  const renderCategoryHeader = (group: LineGroup, cat: Category, isCollapsed: boolean) => {
    const rows = cat.rows.filter((l) => l.included && !l.fromSavings);
    const sum = (f: (l: LineDTO) => Minor | null) => rows.reduce((a, l) => a + (f(l) ?? 0), 0);
    const months = rows.map((l) => lineMonth(l, month, txns, today));
    const remaining = months.some((m) => m.remaining != null) ? months.reduce((a, m) => a + (m.remaining ?? 0), 0) : null;
    return (
      <tr className="cat-row">
        <td>
          <button className="el-btn ghost small" style={{ padding: 4 }} aria-expanded={!isCollapsed} aria-label={`${isCollapsed ? "Show" : "Hide"} items in ${cat.name}`} onClick={() => setCollapsed((c) => ({ ...c, [`${group}:${cat.key}`]: !isCollapsed }))}>
            {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          </button>
        </td>
        <td>
          <div className="flex items-center gap-2">
            <TextCommit value={cat.name!} label={`Category name: ${cat.name}`} maxLength={60} className="font-bold" onCommit={(v) => renameCategory(group, cat.name!, v)} />
            <span className="text-xs el-muted whitespace-nowrap">
              {cat.rows.length} item{cat.rows.length === 1 ? "" : "s"}
            </span>
          </div>
        </td>
        {mode === "review" ? (
          <>
            <td className="hidden md:table-cell" />
            {showEvidence && <td className="num hidden md:table-cell el-amount el-muted">{fmt(sum((l) => l.historicalAvg))}</td>}
            {showEvidence && <td className="num hidden md:table-cell el-amount el-muted">{fmt(sum((l) => l.suggested))}</td>}
            <td className="num el-amount font-bold" title="Monthly equivalent of the items below">
              {fmt(sum((l) => monthlyEquivalent(l)))}
              <span className="el-muted text-xs font-normal">/mo</span>
            </td>
            {showEvidence && <td className="hidden md:table-cell" />}
          </>
        ) : (
          <>
            <td className="num el-amount font-bold">{fmt(sum((l) => plannedFor(l, month)))}</td>
            <td className="num el-amount font-bold">{fmt(months.reduce((a, m) => a + m.actual, 0))}</td>
            <td className="num hidden sm:table-cell font-bold">
              <Remaining value={remaining} income={group === "INCOME"} />
            </td>
            <td className="num hidden md:table-cell el-amount font-bold">{fmt(months.reduce((a, m) => a + (m.forecast ?? 0), 0))}</td>
            <td className="hidden lg:table-cell" />
          </>
        )}
        <td>
          <Menu label={`Actions for category ${cat.name}`} items={[{ label: `Add a line item to ${cat.name}`, onSelect: () => { setCollapsed((c) => ({ ...c, [`${group}:${cat.key}`]: false })); setAddingTo(`${group}:${cat.key}`); } }]} />
        </td>
      </tr>
    );
  };

  return (
    <div className="el-card" style={{ padding: 0 }}>
      <div className="overflow-x-auto el-plan-scroll">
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
            {groups.map(({ group, cats }) => (
              <Fragment key={group}>
                <tr className="group-row">
                  <td colSpan={colCount + 1}>{groupLabel(group, kind)}</td>
                </tr>
                {cats.map((cat) => {
                  const ck = `${group}:${cat.key}`;
                  const isCollapsed = !cat.flat && isClosed(ck);
                  return (
                    <Fragment key={ck}>
                      {!cat.flat && renderCategoryHeader(group, cat, isCollapsed)}
                      {!isCollapsed && cat.rows.map((line) => renderLine(line, cat.rows, group, !cat.flat, cat.key, cat.name))}
                      {!cat.flat && !isCollapsed && addingTo === ck && (
                        <tr>
                          <td />
                          <td colSpan={colCount} style={{ paddingLeft: 28 }}>
                            <AddLine group={group} label={`Add a line item to ${cat.name}`} fixedCategory={cat.name!} startOpen onDone={() => setAddingTo(null)} effectiveFrom={mode === "month" ? month : undefined} />
                          </td>
                        </tr>
                      )}
                      {!cat.flat && !isCollapsed && addingTo !== ck && (
                        <tr>
                          <td />
                          <td colSpan={colCount} style={{ paddingLeft: 28 }}>
                            <button className="el-btn ghost small" onClick={() => setAddingTo(ck)}>
                              <Plus size={14} aria-hidden /> Add item to {cat.name}
                            </button>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                <tr>
                  <td />
                  <td colSpan={colCount}>
                    <AddLine group={group} label={ADD_LABEL[group]} categories={categoryNames(lines, group)} effectiveFrom={mode === "month" ? month : undefined} />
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

  /** Swap a line with its neighbour inside its category. */
  function swap(line: LineDTO, siblings: LineDTO[], dir: 1 | -1) {
    const i = siblings.findIndex((r) => r.id === line.id);
    const other = siblings[i + dir];
    if (!other) return;
    const a = line.sortOrder;
    const b = other.sortOrder === a ? a + dir : other.sortOrder;
    void run("line.update", { lineId: other.id, patch: { sortOrder: a } }, { revision: true, noReload: true });
    void run("line.update", { lineId: line.id, patch: { sortOrder: b } }, { revision: true });
  }
}

interface Category {
  /** Lowercased category name, or "" for lines without one. */
  key: string;
  name: string | null;
  rows: LineDTO[];
  /** Shown as plain rows with no heading: uncategorized lines, or a category whose only item shares its name. */
  flat: boolean;
}

/** Group a budget group's lines by category, in the order the categories first appear. */
function categorize(rows: LineDTO[]): Category[] {
  const sorted = [...rows].sort((a, b) => a.sortOrder - b.sortOrder);
  const map = new Map<string, Category>();
  for (const l of sorted) {
    const name = l.category?.trim() || null;
    const key = (name ?? "").toLowerCase();
    const c = map.get(key) ?? { key, name, rows: [], flat: false };
    c.rows.push(l);
    map.set(key, c);
  }
  const cats = [...map.values()];
  for (const c of cats) c.flat = !c.name || (c.rows.length === 1 && c.rows[0].name.toLowerCase() === c.key);
  // Uncategorized lines last.
  return [...cats.filter((c) => c.name), ...cats.filter((c) => !c.name)];
}

function categoryNames(lines: LineDTO[], group: LineGroup) {
  return [...new Set(lines.filter((l) => l.group === group && l.category?.trim()).map((l) => l.category!.trim()))];
}

function Remaining({ value, income }: { value: Minor | null; income: boolean }) {
  if (value == null) return <span className="el-muted">—</span>;
  if (income) return <span className="el-amount">{value > 0 ? `${formatMoney(value)} expected` : value < 0 ? `${formatMoney(-value)} above plan` : "received"}</span>;
  return <span className={`el-amount ${value < 0 ? "el-loss" : ""}`}>{value < 0 ? `${formatMoney(-value)} over` : `${formatMoney(value)} left`}</span>;
}

function LineDetails({
  line,
  mode,
  categories,
  onUpdate,
  showEvidence,
}: {
  line: LineDTO;
  mode: Mode;
  categories: string[];
  onUpdate: (patch: Record<string, unknown>, label: string) => void;
  showEvidence: boolean;
}) {
  const { run, data } = useBudget();
  const listId = useId();
  const overrides = Object.entries(line.overrides ?? {}).sort();
  return (
    <div className="el-detail-pane el-fit-grid gap-3 py-2 text-sm" style={{ ["--min" as string]: "170px" }}>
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
        <input className="el-input compact" list={listId} maxLength={60} placeholder="None" defaultValue={line.category ?? ""} onBlur={(e) => e.target.value.trim() !== (line.category ?? "") && onUpdate({ category: e.target.value.trim() || null }, "category")} />
        <datalist id={listId}>
          {categories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </label>
      <div className="min-w-0">
        <span className="el-label">Starts</span>
        <MonthPicker compact label={`${line.name} starts`} value={line.effectiveFrom} onChange={(m) => m !== line.effectiveFrom && onUpdate({ effectiveFrom: m }, "start month")} />
      </div>
      <div className="min-w-0">
        <span className="el-label">Ends (optional)</span>
        {line.effectiveTo ? (
          <div className="flex flex-wrap items-center gap-2">
            <MonthPicker compact label={`${line.name} ends`} min={line.effectiveFrom} value={line.effectiveTo} onChange={(m) => m !== line.effectiveTo && onUpdate({ effectiveTo: m }, "end month")} />
            <button className="el-link text-xs" onClick={() => onUpdate({ effectiveTo: null }, "end month")}>
              No end
            </button>
          </div>
        ) : (
          <button className="el-btn ghost small" onClick={() => onUpdate({ effectiveTo: addMonthsYm(line.effectiveFrom, 11) }, "end month")}>
            Set an end month
          </button>
        )}
      </div>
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
      {data && (line.debtId || looksLikeDebt(line)) && <DebtLink line={line} debts={data.debts} simplefin={data.simplefinConnected} onUpdate={onUpdate} />}
      <label className="el-span-all">
        <span className="el-label">Note</span>
        <textarea className="el-textarea" rows={2} maxLength={2000} defaultValue={line.note ?? ""} onBlur={(e) => (e.target.value.trim() || null) !== line.note && onUpdate({ note: e.target.value.trim() || null }, "note")} />
      </label>
      <div className="flex flex-col gap-2">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={line.included} onChange={(e) => onUpdate({ included: e.target.checked }, "inclusion")} /> Count in totals
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={line.fromSavings ?? false} onChange={(e) => onUpdate({ fromSavings: e.target.checked }, "paid from savings")} /> Paid from savings (kept out of monthly totals)
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={line.locked} onChange={(e) => onUpdate({ locked: e.target.checked }, "lock")} /> Lock against AI changes
        </label>
      </div>
      {overrides.length > 0 && (
        <div className="el-span-all">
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

function AddLine({
  group,
  label,
  effectiveFrom,
  categories,
  fixedCategory,
  convert,
  startOpen,
  onDone,
}: {
  group: LineGroup;
  label: string;
  effectiveFrom?: Ym;
  /** Existing categories to pick from, when the category isn't fixed. */
  categories?: string[];
  /** Add the item under this category. */
  fixedCategory?: string;
  /** An uncategorized line that becomes the category for the new item. */
  convert?: LineDTO;
  startOpen?: boolean;
  onDone?: () => void;
}) {
  const { run } = useBudget();
  const [adding, setAdding] = useState(!!startOpen);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const listId = useId();
  const close = () => {
    setAdding(false);
    setName("");
    setCategory("");
    onDone?.();
  };
  if (!adding)
    return (
      <button className="el-btn ghost small" onClick={() => setAdding(true)}>
        <Plus size={14} aria-hidden /> {label}
      </button>
    );
  const submit = async () => {
    const n = name.trim();
    if (!n) return close();
    if (convert && !convert.category && fixedCategory) {
      await run("line.update", { lineId: convert.id, patch: { category: fixedCategory } }, { revision: true, noReload: true });
    }
    const cat = fixedCategory ?? (category.trim() || null);
    const res = await run<{ line: LineDTO }>("line.create", { input: { group, name: n, category: cat, amount: null, effectiveFrom } }, { revision: true });
    if (res?.line) {
      setName("");
      if (!fixedCategory) setCategory("");
      if (startOpen) close();
    }
  };
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {!fixedCategory && (
        <label className="text-xs">
          <span className="el-label">Category (optional)</span>
          <input className="el-input compact" style={{ maxWidth: 200 }} list={listId} placeholder="e.g. Housing" maxLength={60} value={category} onChange={(e) => setCategory(e.target.value)} onKeyDown={(e) => e.key === "Escape" && close()} />
          <datalist id={listId}>
            {(categories ?? []).map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
      )}
      <label className="text-xs">
        <span className="el-label">{fixedCategory ? `Line item in ${fixedCategory}` : "Line item"}</span>
        <input className="el-input compact" style={{ maxWidth: 260 }} autoFocus placeholder={fixedCategory ? "e.g. Rent, Electric, Netflix" : "Name"} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Escape" && close()} />
      </label>
      <button className="el-btn small" type="submit">
        Add
      </button>
      <button className="el-btn ghost small" type="button" onClick={close}>
        {startOpen ? "Cancel" : "Done"}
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

/** A line paid from savings: says so, and when it's next due. */
function FromSavingsChip({ line, today }: { line: LineDTO; today: string }) {
  const next = nextDue(line, today);
  return <span className="el-chip" title="Listed with its schedule but kept out of monthly totals and the cash forecast.">Paid from savings{next ? ` · next ${formatMonth(next.slice(0, 7), "short")}` : ""}</span>;
}

/** Under a debt line's name: the balance and when it's paid off, from the Debt section. */
function DebtChip({ debt }: { debt: DebtDTO | undefined }) {
  if (!debt) return <span className="el-chip warn">Linked debt was removed</span>;
  const bits = [`${formatMoney(debt.balance, { cents: false })} left`];
  if (debt.apr != null) bits.push(`${debt.apr}%${debt.aprIsEstimate ? " est." : ""}`);
  if (debt.payoffMonth) bits.push(`paid off ${formatMonth(debt.payoffMonth, "short")}`);
  else if (debt.notPayingDown) bits.push("payment doesn't cover interest");
  return (
    <span className={`el-chip${debt.notPayingDown ? " warn" : ""}`} title={debt.syncedFrom ? `Balance from ${debt.syncedFrom}, ${formatDay(debt.balanceAsOf, true)}` : `Balance as of ${formatDay(debt.balanceAsOf, true)}`}>
      {bits.join(" · ")}
    </span>
  );
}

/** A line that pays a loan or card: debt payments, or a mortgage, HELOC or loan elsewhere. */
const looksLikeDebt = (line: LineDTO) => line.group === "DEBT_SERVICE" || /\b(mortgage|heloc|home equity|loan|card)\b/i.test(`${line.name} ${line.category ?? ""}`);

/** The debt a line pays: its balance, rate, interest and payoff, entered here or pulled from SimpleFIN. */
function DebtLink({ line, debts, simplefin, onUpdate }: { line: LineDTO; debts: DebtDTO[]; simplefin: boolean; onUpdate: (patch: Record<string, unknown>, label: string) => void }) {
  const { run } = useBudget();
  const id = useId();
  const debt = debts.find((d) => d.id === line.debtId);
  const [editing, setEditing] = useState(false);
  const [pulled, setPulled] = useState<string | null>(null);
  const money = (m: number | null) => (m == null ? "—" : formatMoney(m, { cents: false }));
  const pull = async () => {
    setPulled(null);
    const r = await run<{ accounts: number; created: number; linked: number }>("debts.pull");
    if (r) setPulled(`Checked ${r.accounts} SimpleFIN account${r.accounts === 1 ? "" : "s"}: ${r.created} new debt${r.created === 1 ? "" : "s"}, ${r.linked} line${r.linked === 1 ? "" : "s"} linked.`);
  };
  return (
    <div className="el-span-all space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        {debts.length > 0 && (
          <label>
            <span className="el-label" id={id}>
              Debt this pays
            </span>
            <select className="el-select compact" aria-labelledby={id} value={line.debtId ?? ""} onChange={(e) => onUpdate({ debtId: e.target.value || null }, e.target.value ? "link debt" : "unlink debt")}>
              <option value="">Not linked</option>
              {line.debtId && !debt && <option value={line.debtId}>A debt that was removed</option>}
              {debts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.lender} ({labelOf(DEBT_TYPE_OPTIONS, d.type as never)})
                </option>
              ))}
            </select>
          </label>
        )}
        <button className="el-btn secondary small" aria-expanded={editing} onClick={() => setEditing((x) => !x)}>
          {debt ? "Edit debt details" : "Enter debt details"}
        </button>
        {simplefin && (
          <button className="el-btn ghost small" onClick={() => void pull()}>
            Pull debts from SimpleFIN
          </button>
        )}
        {debt && line.amount !== debt.payment && (
          <button className="el-btn ghost small" onClick={() => onUpdate({ amount: debt.payment }, "use debt payment")}>
            Use its payment ({formatMoney(debt.payment)})
          </button>
        )}
      </div>
      {pulled && <p className="text-xs el-muted" role="status">{pulled}</p>}
      {!debt && !editing && <p className="text-xs el-muted">Enter this debt&apos;s balance and rate to see what it costs in interest and when it&apos;s paid off.{simplefin ? " Or pull your loans and cards from SimpleFIN." : ""}</p>}
      {editing && <DebtForm line={line} debt={debt} onDone={() => setEditing(false)} />}
      {debt && !editing && (
        <dl className="el-fit-grid gap-2 text-xs" style={{ ["--min" as string]: "130px" }}>
          <DebtFact label="Balance" value={money(debt.balance)} hint={debt.balanceEstimated ? `Estimated · verified ${formatDay(debt.balanceAsOf, true)}` : debt.syncedFrom ? `From ${debt.syncedFrom} · ${formatDay(debt.balanceAsOf, true)}` : `As of ${formatDay(debt.balanceAsOf, true)}`} />
          <DebtFact label="APR" value={debt.apr == null ? "Not set" : `${debt.apr}%${debt.aprIsEstimate ? " (est.)" : ""}`} />
          <DebtFact label="Payment" value={formatMoney(debt.payment)} hint={debt.lastPayment ? `Paid ${formatMoney(debt.lastPayment.amount)} on ${formatDay(debt.lastPayment.date, true)}` : undefined} />
          <DebtFact label="Payoff date" value={debt.payoffMonth ? formatMonth(debt.payoffMonth, "short") : debt.notPayingDown ? "Never at this payment" : debt.apr == null ? "Needs the APR" : "—"} />
          <DebtFact label="Interest / mo" value={money(debt.monthlyInterest)} />
          <DebtFact label="Interest this year" value={money(debt.yearlyInterest)} />
          <DebtFact label="Interest left" value={money(debt.remainingInterest)} />
        </dl>
      )}
    </div>
  );
}

/** Lender, type, balance, rate and payment for the debt a line pays. Saved like the Debt page saves them. */
function DebtForm({ line, debt, onDone }: { line: LineDTO; debt: DebtDTO | undefined; onDone: () => void }) {
  const { run, data } = useBudget();
  const today = data?.today ?? new Date().toISOString().slice(0, 10);
  const guessType = (n: string) => (/mortgage/i.test(n) ? "MORTGAGE" : /heloc|equity/i.test(n) ? "HELOC" : /auto|car|truck|van|vehicle/i.test(n) ? "AUTO" : /card/i.test(n) ? "CREDIT_CARD" : /student/i.test(n) ? "STUDENT" : "PERSONAL");
  const dollars = (m: number | null | undefined) => (m == null ? "" : (m / 100).toFixed(2));
  const [f, setF] = useState({
    lender: debt?.lender ?? (line.name.match(/\(([^)]+)\)/)?.[1] ?? line.name),
    type: debt?.type ?? guessType(`${line.name} ${line.category ?? ""}`),
    balance: dollars(debt?.balance),
    balanceAsOf: debt && !debt.syncedFrom ? debt.balanceAsOf : today,
    apr: debt?.apr == null ? "" : String(debt.apr),
    monthlyPayment: dollars(debt ? debt.monthlyPayment : line.amount),
  });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const synced = !!debt?.syncedFrom;
  const save = async () => {
    setError(null);
    const balance = Number(f.balance.replace(/[$,]/g, ""));
    const payment = Number(f.monthlyPayment.replace(/[$,]/g, ""));
    const apr = f.apr.trim() === "" ? null : Number(f.apr.replace("%", ""));
    if (!f.lender.trim()) return setError("Enter the lender.");
    if (!synced && (!Number.isFinite(balance) || balance < 0)) return setError("Enter the balance you owe.");
    if (!Number.isFinite(payment) || payment < 0) return setError("Enter the monthly payment.");
    if (apr != null && (!Number.isFinite(apr) || apr < 0 || apr > 100)) return setError("Enter the APR as a percent, like 6.5.");
    const input = { lender: f.lender.trim(), type: f.type, monthlyPayment: payment, apr, ...(synced ? {} : { balance, balanceAsOf: f.balanceAsOf }) };
    try {
      await run("debt.save", { lineId: line.id, input }, { throws: true });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="el-card space-y-2" style={{ padding: 10 }}>
      <div className="el-fit-grid gap-2" style={{ ["--min" as string]: "170px" }}>
        <label>
          <span className="el-label">Lender</span>
          <input className="el-input compact" value={f.lender} maxLength={120} onChange={set("lender")} />
        </label>
        <label>
          <span className="el-label">Type</span>
          <select className="el-select compact" value={f.type} onChange={set("type")}>
            {DEBT_TYPE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="el-label">APR (%)</span>
          <input className="el-input compact" inputMode="decimal" placeholder="e.g. 6.5" value={f.apr} onChange={set("apr")} />
        </label>
        <label>
          <span className="el-label">Balance owed ($)</span>
          <input className="el-input compact" inputMode="decimal" value={f.balance} disabled={synced} onChange={set("balance")} />
          {synced && <span className="text-xs el-muted">Kept current by {debt!.syncedFrom} through SimpleFIN</span>}
        </label>
        {!synced && (
          <label>
            <span className="el-label">Balance as of</span>
            <input className="el-input compact" type="date" max={today} value={f.balanceAsOf} onChange={set("balanceAsOf")} />
          </label>
        )}
        <label>
          <span className="el-label">Monthly payment ($)</span>
          <input className="el-input compact" inputMode="decimal" value={f.monthlyPayment} onChange={set("monthlyPayment")} />
          {f.type === "MORTGAGE" && <span className="text-xs el-muted">Principal and interest; escrow can be added on the Debt page.</span>}
        </label>
      </div>
      {error && <p className="text-xs" style={{ color: "var(--el-danger, #b42318)" }} role="alert">{error}</p>}
      <div className="flex gap-2">
        <button className="el-btn small" onClick={() => void save()}>
          {debt ? "Save" : "Add debt"}
        </button>
        <button className="el-btn ghost small" onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function DebtFact({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="el-card" style={{ padding: "6px 8px" }}>
      <dt className="el-muted">{label}</dt>
      <dd className="font-bold tabular-nums">{value}</dd>
      {hint && <dd className="el-muted">{hint}</dd>}
    </div>
  );
}
