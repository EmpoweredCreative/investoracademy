"use client";

/**
 * Spreadsheet import: upload → check the mapping → preview what will be accepted,
 * excluded, treated as a duplicate or left for review → import. Nothing reaches the
 * budget until "Import". A committed import can be rolled back without losing later edits.
 */
import { useMemo, useState } from "react";
import type { Mapping, PreviewRecord, SheetMapping } from "@/lib/stewardship/import/analyze";
import type { LineGroup } from "@/lib/stewardship/plan";
import { formatMoney, sum } from "@/lib/stewardship/money";
import { formatMonth } from "@/lib/stewardship/months";
import { groupLabel, type BudgetKind } from "@/lib/stewardship/defaults";
import { ApiError, budgetAction, request } from "./api";
import { useBudget } from "./BudgetContext";
import { Notice } from "./ui";

interface PreviewResponse {
  batch: { id: string; fileName: string; kind: string; status: string };
  mapping: Mapping;
  sheets: { name: string; rowCount: number; sample: string[][] }[];
  preview: { records: PreviewRecord[]; counts: Record<string, number>; warnings: string[] };
  notes: string[];
  alreadyImported: string | null;
}

const DISP = [
  { key: "accepted", label: "Accepted" },
  { key: "unresolved", label: "Needs a decision" },
  { key: "duplicate", label: "Duplicates" },
  { key: "excluded", label: "Excluded" },
] as const;

export function ImportWizard({ onDone }: { onDone?: () => void }) {
  const { budgetId, data, reload } = useBudget();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [res, setRes] = useState<PreviewResponse | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [tab, setTab] = useState<(typeof DISP)[number]["key"]>("accepted");
  const [result, setResult] = useState<string | null>(null);
  const kind = (data?.budget.kind ?? "PERSONAL") as BudgetKind;

  const upload = async () => {
    if (!file || !budgetId) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await request<PreviewResponse>(`/api/stewardship/budgets/${budgetId}/imports`, { method: "POST", body: fd });
      setRes(r);
      setMapping(r.mapping);
      setTab(r.preview.counts.unresolved ? "unresolved" : "accepted");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const repreview = async (m: Mapping) => {
    if (!res || !budgetId) return;
    setMapping(m);
    setBusy(true);
    setError(null);
    try {
      setRes(await budgetAction<PreviewResponse>(budgetId, "import.preview", { batchId: res.batch.id, mapping: m }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const setSheet = (i: number, patch: Partial<SheetMapping>) => {
    if (!mapping) return;
    const sheets = mapping.sheets.map((s, j) => (j === i ? { ...s, ...patch } : s));
    void repreview({ ...mapping, sheets });
  };

  const overrideRow = (rec: PreviewRecord, patch: { skip?: boolean; group?: LineGroup; transfer?: boolean }) => {
    if (!mapping) return;
    const i = mapping.sheets.findIndex((s) => s.sheet === rec.sheet);
    if (i < 0) return;
    const s = mapping.sheets[i];
    const key = String(rec.row);
    setSheet(i, { rowOverrides: { ...(s.rowOverrides ?? {}), [key]: { ...(s.rowOverrides?.[key] ?? {}), ...patch } } });
  };

  const commit = async () => {
    if (!res || !budgetId) return;
    setBusy(true);
    setError(null);
    try {
      const r = await budgetAction<{ createdLines: number; protectedLines: number; transactions: number; review: number }>(budgetId, "import.commit", { batchId: res.batch.id });
      setResult(
        `Imported: ${r.createdLines} new budget item${r.createdLines === 1 ? "" : "s"}, ${r.transactions} transaction${r.transactions === 1 ? "" : "s"}.` +
          (r.protectedLines ? ` ${r.protectedLines} item${r.protectedLines === 1 ? "" : "s"} you'd already edited kept your values.` : "") +
          (r.review ? ` ${r.review} row${r.review === 1 ? "" : "s"} wait for your decision in Review & Customize.` : "")
      );
      setRes({ ...res, batch: { ...res.batch, status: "committed" } });
      await reload();
      onDone?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Import failed. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  };

  const rollback = async () => {
    if (!res || !budgetId) return;
    setBusy(true);
    try {
      const r = await budgetAction<{ removedTransactions: number; keptTransactions: number; keptLines: number }>(budgetId, "import.rollback", { batchId: res.batch.id });
      setResult(`Rolled back. Removed ${r.removedTransactions} transactions; kept ${r.keptTransactions} you'd annotated and ${r.keptLines} items you'd edited.`);
      setRes({ ...res, batch: { ...res.batch, status: "rolled_back" } });
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const shown = useMemo(() => res?.preview.records.filter((r) => r.disposition === tab).slice(0, 300) ?? [], [res, tab]);
  const committed = res?.batch.status === "committed";

  return (
    <div className="space-y-4">
      {!res && (
        <div className="space-y-2">
          <p className="text-sm el-muted">
            Any Excel workbook (.xlsx) or CSV: a budget with months across the top, a transaction export, or both. No template needed. Macros and external links are never run; formulas use the values Excel last saved.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input type="file" accept=".xlsx,.xlsm,.csv,text/csv" aria-label="Spreadsheet file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm" />
            <button className="el-btn" disabled={!file || busy} onClick={() => void upload()}>
              {busy ? "Reading…" : "Read file"}
            </button>
          </div>
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {result && <Notice tone="info">{result}</Notice>}

      {res && mapping && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-bold">{res.batch.fileName}</p>
            {!committed && (
              <button
                className="el-btn ghost small"
                onClick={() => {
                  setRes(null);
                  setFile(null);
                }}
              >
                Choose a different file
              </button>
            )}
          </div>
          {res.alreadyImported && <Notice>This exact file was imported on {new Date(res.alreadyImported).toLocaleDateString()}. Records already in your budget are marked as duplicates and won&apos;t be added twice.</Notice>}
          {[...res.notes, ...res.preview.warnings].map((n) => (
            <Notice key={n}>{n}</Notice>
          ))}

          {!committed && (
            <details className="el-card" open={res.preview.counts.accepted === 0}>
              <summary className="font-bold cursor-pointer">How each sheet is read</summary>
              <div className="space-y-4 mt-3">
                {mapping.sheets.map((s, i) => (
                  <SheetEditor key={s.sheet} sheet={s} sample={res.sheets.find((x) => x.name === s.sheet)?.sample ?? []} onChange={(p) => setSheet(i, p)} />
                ))}
              </div>
            </details>
          )}

          <div className="el-tabs" role="tablist" aria-label="Preview">
            {DISP.map((d) => (
              <button key={d.key} role="tab" aria-selected={tab === d.key} aria-current={tab === d.key ? "page" : undefined} className="el-tab" onClick={() => setTab(d.key)}>
                {d.label} ({res.preview.counts[d.key] ?? 0})
              </button>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="el-table text-sm">
              <thead>
                <tr>
                  <th>Where</th>
                  <th>Item</th>
                  <th>Type</th>
                  <th className="num">Amount</th>
                  <th>Why</th>
                  {!committed && <th>Choose</th>}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.ref}>
                    <td className="text-xs el-muted whitespace-nowrap">
                      {r.sheet} · row {r.row + 1}
                    </td>
                    <td>{r.type === "plan" ? r.name : `${r.date} · ${r.description}`}</td>
                    <td>
                      {committed ? (
                        r.group ? groupLabel(r.group, kind) : "—"
                      ) : (
                        <select className="el-select compact" aria-label={`Type for ${r.type === "plan" ? r.name : r.description}`} value={r.group ?? ""} onChange={(e) => e.target.value && overrideRow(r, { group: e.target.value as LineGroup, skip: false })}>
                          <option value="">Choose…</option>
                          {(["INCOME", "EXPENSE", "DEBT_SERVICE", "ALLOCATION"] as LineGroup[]).map((g) => (
                            <option key={g} value={g}>
                              {groupLabel(g, kind)}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td className="num el-amount">
                      {r.type === "plan" ? (
                        <span title={Object.entries(r.months).map(([m, v]) => `${formatMonth(m, "short")}: ${formatMoney(v)}`).join("\n")}>
                          {formatMoney(sum(Object.values(r.months)))} <span className="el-muted text-xs">over {Object.keys(r.months).length} mo</span>
                        </span>
                      ) : (
                        formatMoney(r.amount, { sign: true })
                      )}
                    </td>
                    <td className="text-xs el-muted">
                      {r.reason}
                      {r.flags.map((f) => (
                        <span key={f} className="el-chip warn ml-1">
                          {f}
                        </span>
                      ))}
                    </td>
                    {!committed && (
                      <td className="whitespace-nowrap">
                        <label className="text-xs inline-flex items-center gap-1 mr-2">
                          <input type="checkbox" checked={r.disposition === "excluded" && r.reason.startsWith("Skipped")} onChange={(e) => overrideRow(r, { skip: e.target.checked })} /> Skip
                        </label>
                        {r.type === "actual" && (
                          <label className="text-xs inline-flex items-center gap-1">
                            <input type="checkbox" checked={r.transfer} onChange={(e) => overrideRow(r, { transfer: e.target.checked })} /> Transfer
                          </label>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={6} className="el-muted text-sm">
                      Nothing here.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!committed && res.batch.status === "preview" && (
              <button className="el-btn" disabled={busy || (res.preview.counts.accepted ?? 0) + (res.preview.counts.unresolved ?? 0) === 0} onClick={() => void commit()}>
                {busy ? "Working…" : `Import ${res.preview.counts.accepted ?? 0} records`}
              </button>
            )}
            {committed && (
              <button className="el-btn danger" disabled={busy} onClick={() => void rollback()}>
                Roll back this import
              </button>
            )}
            {!committed && (res.preview.counts.unresolved ?? 0) > 0 && <span className="text-xs el-muted">Rows that need a decision are kept out of totals and listed in Review &amp; Customize.</span>}
          </div>
        </>
      )}
    </div>
  );
}

function ColSelect({ label, value, field, cols, onChange }: { label: string; value: number | undefined; field: keyof SheetMapping; cols: { i: number; label: string }[]; onChange: (p: Partial<SheetMapping>) => void }) {
  return (
    <label className="text-xs">
      <span className="el-label">{label}</span>
      <select className="el-select compact" value={value ?? ""} onChange={(e) => onChange({ [field]: e.target.value === "" ? undefined : Number(e.target.value) } as Partial<SheetMapping>)}>
        <option value="">None</option>
        {cols.map((c) => (
          <option key={c.i} value={c.i}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function SheetEditor({ sheet, sample, onChange }: { sheet: SheetMapping; sample: string[][]; onChange: (p: Partial<SheetMapping>) => void }) {
  const header = sample[sheet.headerRow] ?? [];
  const cols = header.map((h, i) => ({ i, label: `${String.fromCharCode(65 + (i % 26))}${h ? ` · ${h.slice(0, 24)}` : ""}` }));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <p className="font-bold text-sm">{sheet.sheet}</p>
        <label className="text-xs">
          <span className="el-label">This sheet is</span>
          <select className="el-select compact" value={sheet.kind} onChange={(e) => onChange({ kind: e.target.value as SheetMapping["kind"] })}>
            <option value="monthly">A budget with months across the top</option>
            <option value="transactions">Transactions, one per row</option>
            <option value="list">A list of budget amounts</option>
            <option value="skip">Not needed</option>
          </select>
        </label>
        {sheet.kind !== "skip" && (
          <label className="text-xs">
            <span className="el-label">Header row</span>
            <input className="el-input compact" type="number" min={1} style={{ width: 80 }} value={sheet.headerRow + 1} onChange={(e) => onChange({ headerRow: Math.max(0, Number(e.target.value) - 1) })} />
          </label>
        )}
      </div>
      {sheet.kind === "monthly" && (
        <div className="flex flex-wrap gap-3 items-end">
          <ColSelect cols={cols} onChange={onChange} label="Item names" value={sheet.labelCol} field="labelCol" />
          <ColSelect cols={cols} onChange={onChange} label="Type column (optional)" value={sheet.groupCol} field="groupCol" />
          <div className="text-xs">
            <span className="el-label">Month columns</span>
            <div className="flex flex-wrap gap-1">
              {(sheet.monthCols ?? []).map((mc, j) => (
                <span key={mc.col} className="el-chip">
                  {String.fromCharCode(65 + (mc.col % 26))}: {formatMonth(mc.month, "short")}
                  <select
                    className="bg-transparent text-xs"
                    aria-label={`Column ${mc.col + 1} holds`}
                    value={mc.layer}
                    onChange={(e) => onChange({ monthCols: (sheet.monthCols ?? []).map((x, k) => (k === j ? { ...x, layer: e.target.value as "planned" | "actual" } : x)) })}
                  >
                    <option value="planned">budgeted</option>
                    <option value="actual">actual</option>
                  </select>
                </span>
              ))}
              {(sheet.monthCols ?? []).length === 0 && <span className="el-muted">No month headers found. Check the header row.</span>}
            </div>
          </div>
        </div>
      )}
      {sheet.kind === "transactions" && (
        <div className="flex flex-wrap gap-3 items-end">
          <ColSelect cols={cols} onChange={onChange} label="Date" value={sheet.dateCol} field="dateCol" />
          <ColSelect cols={cols} onChange={onChange} label="Description" value={sheet.descCol} field="descCol" />
          <ColSelect cols={cols} onChange={onChange} label="Amount" value={sheet.amountCol} field="amountCol" />
          <ColSelect cols={cols} onChange={onChange} label="Money out (if separate)" value={sheet.debitCol} field="debitCol" />
          <ColSelect cols={cols} onChange={onChange} label="Money in (if separate)" value={sheet.creditCol} field="creditCol" />
          <ColSelect cols={cols} onChange={onChange} label="Category" value={sheet.categoryCol} field="categoryCol" />
        </div>
      )}
      {sheet.kind === "list" && (
        <div className="flex flex-wrap gap-3 items-end">
          <ColSelect cols={cols} onChange={onChange} label="Item names" value={sheet.labelCol} field="labelCol" />
          <ColSelect cols={cols} onChange={onChange} label="Amount" value={sheet.amountCol} field="amountCol" />
          <ColSelect cols={cols} onChange={onChange} label="Type column (optional)" value={sheet.groupCol} field="groupCol" />
        </div>
      )}
      {sheet.kind !== "skip" && (
        <label className="text-xs flex items-center gap-2">
          <input type="checkbox" checked={!!sheet.negativeIsSpending} onChange={(e) => onChange({ negativeIsSpending: e.target.checked })} /> Spending is written as negative numbers
        </label>
      )}
      {sample.length > 0 && (
        <details>
          <summary className="text-xs el-link cursor-pointer">Show the first rows</summary>
          <div className="overflow-x-auto mt-2">
            <table className="el-table text-xs">
              <tbody>
                {sample.map((row, r) => (
                  <tr key={r} style={r === sheet.headerRow ? { fontWeight: 700 } : undefined}>
                    <td className="el-muted">{r + 1}</td>
                    {row.map((c, k) => (
                      <td key={k} className="whitespace-nowrap">
                        {c}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
