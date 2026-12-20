"use client";

/**
 * Transactions: what actually happened. Bank and imported records stay as the source
 * sent them; you classify, split, exclude, annotate or mark them as transfers instead.
 */
import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { TxnDTO } from "@/lib/stewardship/service";
import { formatMoney, parseMinor, sum, minorToInput } from "@/lib/stewardship/money";
import { formatDay, formatMonth } from "@/lib/stewardship/months";
import { groupLabel, lineLabel, sortForPicker, type BudgetKind } from "@/lib/stewardship/defaults";
import { GROUP_ORDER } from "@/lib/stewardship/plan";
import { suggestMatches } from "@/lib/stewardship/receivables";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { Dialog, EmptyState, ErrorBlock, LoadingBlock, Menu, MonthSelect, Notice } from "@/components/stewardship/ui";

export default function TransactionsPage() {
  const params = useSearchParams();
  const { data, error, reload, month, setMonth, run } = useBudget();
  const [lineFilter, setLineFilter] = useState(params.get("line") ?? "");
  const [allMonths, setAllMonths] = useState(false);
  const [q, setQ] = useState("");
  const [split, setSplit] = useState<TxnDTO | null>(null);
  const [note, setNote] = useState<TxnDTO | null>(null);
  const [adding, setAdding] = useState(false);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.transactions.filter(
      (t) =>
        (allMonths || t.date.slice(0, 7) === month) &&
        (!lineFilter || (lineFilter === "none" ? !t.lineId && !t.isTransfer && !t.isSplitParent : t.lineId === lineFilter)) &&
        (!needle || `${t.description} ${t.counterparty ?? ""} ${t.note ?? ""}`.toLowerCase().includes(needle))
    );
  }, [data, month, allMonths, lineFilter, q]);

  if (error && !data) return <ErrorBlock message={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock rows={8} />;
  const kind = data.budget.kind as BudgetKind;
  const cur = data.budget.currency;
  const matches = data.invoices.length
    ? suggestMatches(
        data.invoices.filter((i) => i.status !== "unreadable"),
        data.transactions.map((t) => ({ id: t.id, date: t.date, amount: t.amount, counterparty: t.counterparty, description: t.description, invoiceId: t.invoiceId, pending: t.pending, excluded: t.excluded })),
        data.today
      ).slice(0, 10)
    : [];

  const patch = (t: TxnDTO, p: Record<string, unknown>) => void run("txn.update", { txnId: t.id, patch: p });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        {!allMonths && <MonthSelect month={month} onChange={setMonth} />}
        <label className="text-sm flex items-center gap-2">
          <input type="checkbox" checked={allMonths} onChange={(e) => setAllMonths(e.target.checked)} /> All months
        </label>
        <label className="text-xs">
          <span className="el-label">Budget item</span>
          <select className="el-select compact" value={lineFilter} onChange={(e) => setLineFilter(e.target.value)}>
            <option value="">All</option>
            <option value="none">Not assigned</option>
            {sortForPicker(data.lines).map((l) => (
              <option key={l.id} value={l.id}>
                {lineLabel(l)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs">
          <span className="el-label">Search</span>
          <input className="el-input compact" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Description, payee or note" />
        </label>
        <button className="el-btn ml-auto" onClick={() => setAdding(true)}>
          Add transaction
        </button>
      </div>

      {matches.length > 0 && (
        <section className="el-card space-y-2">
          <h2 className="el-h2">Possible invoice payments</h2>
          <p className="text-xs el-muted">Suggestions only. A confirmed match counts the deposit once, and the invoice keeps only its unpaid balance in the forecast.</p>
          <ul className="text-sm space-y-1">
            {matches.map((m) => {
              const inv = data.invoices.find((i) => i.id === m.invoiceId);
              const dep = data.transactions.find((t) => t.id === m.depositId);
              return (
                <li key={`${m.invoiceId}-${m.depositId}`} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {dep && `${formatDay(dep.date)} · ${dep.description}`} <span className="el-amount">{formatMoney(m.amount)}</span> → invoice {inv?.number ?? ""} {inv?.customer ?? ""} <span className="el-muted text-xs">({m.reasons.join(", ")})</span>
                  </span>
                  <button className="el-btn small secondary" onClick={() => void run("match.confirm", { invoiceId: m.invoiceId, transactionId: m.depositId })}>
                    Confirm match
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {rows.length === 0 ? (
        <EmptyState
          title={data.transactions.length ? "No transactions match" : "No transactions yet"}
          body={data.transactions.length ? "Try another month or filter." : "Add them by hand, import a spreadsheet, or connect an account in Connections."}
        />
      ) : (
        <div className="el-card overflow-x-auto" style={{ padding: 0 }}>
          <table className="el-table text-sm">
            <thead>
              <tr>
                <th>Date</th>
                <th>Description</th>
                <th>Budget item</th>
                <th className="num">Amount</th>
                <th>
                  <span className="el-sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} style={t.excluded || t.isSplitParent ? { opacity: 0.6 } : undefined}>
                  <td className="whitespace-nowrap el-num">{formatDay(t.date)}</td>
                  <td>
                    <div>{t.description}</div>
                    <div className="flex flex-wrap gap-1 mt-0.5">
                      {t.counterparty && <span className="text-xs el-muted">{t.counterparty}</span>}
                      <span className="el-chip">{t.source === "manual" ? "Entered by you" : t.source === "import" ? "Imported" : t.source}</span>
                      {t.pending && <span className="el-chip warn">Pending</span>}
                      {t.isTransfer && <span className="el-chip">Transfer</span>}
                      {t.excluded && <span className="el-chip warn">Excluded</span>}
                      {t.isSplitParent && <span className="el-chip">Split</span>}
                      {t.splitParentId && <span className="el-chip">Part of a split</span>}
                      {t.invoiceId && <span className="el-chip gold">Invoice payment</span>}
                      {t.note && (
                        <span className="text-xs el-muted" title={t.note}>
                          Note: {t.note.slice(0, 60)}
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    {t.isSplitParent ? (
                      <span className="text-xs el-muted">See its parts</span>
                    ) : (
                      <select className="el-select compact" aria-label={`Budget item for ${t.description}`} value={t.lineId ?? ""} onChange={(e) => patch(t, { lineId: e.target.value || null })}>
                        <option value="">Not assigned</option>
                        {GROUP_ORDER.map((g) => (
                          <optgroup key={g} label={groupLabel(g, kind)}>
                            {sortForPicker(data.lines.filter((l) => l.group === g))
                              .map((l) => (
                                <option key={l.id} value={l.id}>
                                  {lineLabel(l)}
                                </option>
                              ))}
                          </optgroup>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className={`num el-amount ${t.amount > 0 ? "el-gain" : ""}`}>
                    {formatMoney(t.amount, { currency: cur, sign: true })}
                    <span className="el-sr">{t.amount > 0 ? " in" : " out"}</span>
                  </td>
                  <td>
                    <Menu
                      label={`Actions for ${t.description}`}
                      items={[
                        { label: "Split…", hidden: t.isSplitParent || !!t.splitParentId, onSelect: () => setSplit(t) },
                        { label: "Undo split", hidden: !t.isSplitParent, onSelect: () => void run("txn.unsplit", { txnId: t.id }) },
                        { label: t.excluded ? "Include in totals" : "Exclude from totals", onSelect: () => patch(t, { excluded: !t.excluded }) },
                        { label: t.isTransfer ? "Not a transfer" : "Mark as transfer", onSelect: () => patch(t, { isTransfer: !t.isTransfer }) },
                        { label: t.note ? "Edit note" : "Add note", onSelect: () => setNote(t) },
                        { label: "Unmatch invoice", hidden: !t.invoiceId, onSelect: () => void run("match.confirm", { invoiceId: t.invoiceId, transactionId: null, unmatch: t.id }) },
                        { label: "Delete", hidden: t.source !== "manual" || !!t.splitParentId, danger: true, onSelect: () => void run("txn.delete", { txnId: t.id }) },
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3} className="text-xs el-muted">
                  {rows.length} shown{allMonths ? "" : ` for ${formatMonth(month)}`}. Totals skip excluded, pending and split originals.
                </td>
                <td className="num el-amount font-bold">{formatMoney(sum(rows.filter((t) => !t.excluded && !t.isSplitParent && !t.pending).map((t) => t.amount)), { currency: cur, sign: true })}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <SplitDialog txn={split} onClose={() => setSplit(null)} lines={sortForPicker(data.lines).map((l) => ({ id: l.id, name: l.name }))} />
      <NoteDialog txn={note} onClose={() => setNote(null)} />
      <AddDialog open={adding} onClose={() => setAdding(false)} lines={sortForPicker(data.lines).map((l) => ({ id: l.id, name: l.name, group: l.group }))} today={data.today} />
    </div>
  );
}

function SplitDialog({ txn, onClose, lines }: { txn: TxnDTO | null; onClose: () => void; lines: { id: string; name: string }[] }) {
  const { run } = useBudget();
  const [parts, setParts] = useState<{ amount: string; lineId: string }[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [forId, setForId] = useState<string | null>(null);
  if (txn && forId !== txn.id) {
    setForId(txn.id);
    setParts([
      { amount: minorToInput(Math.abs(txn.amount)), lineId: txn.lineId ?? "" },
      { amount: "", lineId: "" },
    ]);
    setErr(null);
  }
  if (!txn) return null;
  const total = Math.abs(txn.amount);
  const values = parts.map((p) => parseMinor(p.amount) ?? 0);
  const left = total - sum(values);
  const submit = async () => {
    if (left !== 0) return setErr(`The parts must add up to ${formatMoney(total)}. ${formatMoney(Math.abs(left))} ${left > 0 ? "left to assign" : "too much"}.`);
    const sign = txn.amount < 0 ? -1 : 1;
    const r = await run("txn.split", { txnId: txn.id, input: { parts: parts.map((p, i) => ({ amount: sign * values[i], lineId: p.lineId || null })) } });
    if (r) onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Split ${txn.description}`}
      footer={
        <>
          <button className="el-btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="el-btn" onClick={() => void submit()}>
            Split
          </button>
        </>
      }
    >
      <p className="text-sm el-muted mb-2">The original stays as the bank sent it; the parts are what count. Total {formatMoney(total)}.</p>
      <div className="space-y-2">
        {parts.map((p, i) => (
          <div key={i} className="flex gap-2">
            <input className="el-input compact el-amount" style={{ width: 130 }} aria-label={`Part ${i + 1} amount`} value={p.amount} onChange={(e) => setParts((ps) => ps.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
            <select className="el-select compact" aria-label={`Part ${i + 1} budget item`} value={p.lineId} onChange={(e) => setParts((ps) => ps.map((x, j) => (j === i ? { ...x, lineId: e.target.value } : x)))}>
              <option value="">Not assigned</option>
              {sortForPicker(lines).map((l) => (
                <option key={l.id} value={l.id}>
                  {lineLabel(l)}
                </option>
              ))}
            </select>
            {parts.length > 2 && (
              <button className="el-btn ghost small" aria-label={`Remove part ${i + 1}`} onClick={() => setParts((ps) => ps.filter((_, j) => j !== i))}>
                ✕
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between mt-2 text-sm">
        <button className="el-link" onClick={() => setParts((ps) => [...ps, { amount: left > 0 ? minorToInput(left) : "", lineId: "" }])}>
          Add a part
        </button>
        <span className={left === 0 ? "el-muted" : "el-loss"}>{left === 0 ? "Adds up" : `${formatMoney(Math.abs(left))} ${left > 0 ? "left" : "over"}`}</span>
      </div>
      {err && <Notice tone="error" className="mt-2">{err}</Notice>}
    </Dialog>
  );
}

function NoteDialog({ txn, onClose }: { txn: TxnDTO | null; onClose: () => void }) {
  const { run } = useBudget();
  const [text, setText] = useState("");
  const [forId, setForId] = useState<string | null>(null);
  if (txn && forId !== txn.id) {
    setForId(txn.id);
    setText(txn.note ?? "");
  }
  return (
    <Dialog
      open={!!txn}
      onClose={() => {
        setForId(null);
        onClose();
      }}
      title="Note"
      footer={
        <button
          className="el-btn"
          onClick={async () => {
            if (txn && (await run("txn.update", { txnId: txn.id, patch: { note: text.trim() || null } }))) {
              setForId(null);
              onClose();
            }
          }}
        >
          Save note
        </button>
      }
    >
      <textarea className="el-textarea" rows={4} maxLength={2000} aria-label="Note" value={text} onChange={(e) => setText(e.target.value)} />
    </Dialog>
  );
}

function AddDialog({ open, onClose, lines, today }: { open: boolean; onClose: () => void; lines: { id: string; name: string; group: string }[]; today: string }) {
  const { run } = useBudget();
  const [date, setDate] = useState(today);
  const [desc, setDesc] = useState("");
  const [amount, setAmount] = useState("");
  const [dir, setDir] = useState<"out" | "in">("out");
  const [lineId, setLineId] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    const v = parseMinor(amount);
    if (!desc.trim()) return setErr("Add a description.");
    if (v == null || v === 0) return setErr("Enter an amount.");
    const r = await run("txn.create", { input: { date, description: desc.trim(), amount: (dir === "out" ? -1 : 1) * Math.abs(v), lineId: lineId || null } });
    if (r) {
      setDesc("");
      setAmount("");
      setErr(null);
      onClose();
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a transaction"
      footer={
        <>
          <button className="el-btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="el-btn" onClick={() => void submit()}>
            Add
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2 text-sm">
        <label>
          <span className="el-label">Date</span>
          <input className="el-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          <span className="el-label">Description</span>
          <input className="el-input" maxLength={200} value={desc} onChange={(e) => setDesc(e.target.value)} />
        </label>
        <fieldset>
          <legend className="el-label">Direction</legend>
          <label className="mr-3">
            <input type="radio" checked={dir === "out"} onChange={() => setDir("out")} /> Money out
          </label>
          <label>
            <input type="radio" checked={dir === "in"} onChange={() => setDir("in")} /> Money in
          </label>
        </fieldset>
        <label>
          <span className="el-label">Amount</span>
          <input className="el-input el-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="sm:col-span-2">
          <span className="el-label">Budget item</span>
          <select className="el-select" value={lineId} onChange={(e) => setLineId(e.target.value)}>
            <option value="">Not assigned</option>
            {sortForPicker(lines).map((l) => (
              <option key={l.id} value={l.id}>
                {lineLabel(l)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {err && <Notice tone="error" className="mt-2">{err}</Notice>}
    </Dialog>
  );
}
