"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { MigrationReport } from "@/lib/stewardship/migrate";
import { formatMoney, parseMinor, minorToInput } from "@/lib/stewardship/money";
import { formatMonth } from "@/lib/stewardship/months";
import { budgetAction, request } from "@/components/stewardship/api";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { VersionsDialog } from "@/components/stewardship/VersionsDialog";
import { ErrorBlock, LoadingBlock, Notice } from "@/components/stewardship/ui";

interface Note {
  id: string;
  body: string;
  month: string | null;
  createdAt: string;
}

export default function SettingsPage() {
  const router = useRouter();
  const { data, error, reload, patchBudget, run, budgetId, refreshBudgets } = useBudget();
  const [versions, setVersions] = useState(false);
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [noteText, setNoteText] = useState("");
  const [archiveAsk, setArchiveAsk] = useState(false);
  const [foresight, setForesight] = useState<{ configured: boolean; consented: boolean; sends: string } | null>(null);

  const loadNotes = useCallback(async () => {
    if (!budgetId) return;
    const r = await run<{ notes: Note[] }>("note.list", {}, { noReload: true });
    if (r) setNotes(r.notes);
  }, [budgetId, run]);
  useEffect(() => {
    if (budgetId) budgetAction<{ notes: Note[] }>(budgetId, "note.list").then((r) => setNotes(r.notes), () => setNotes([]));
    request<{ configured: boolean; consented: boolean; sends: string }>("/api/stewardship/foresight").then(setForesight, () => undefined);
  }, [budgetId]);

  if (error && !data) return <ErrorBlock message={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock rows={6} />;
  const b = data.budget;

  return (
    <div className="space-y-5 max-w-3xl">
      <section className="el-card space-y-4">
        <h2 className="el-h2">This budget</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <label>
            <span className="el-label">Name</span>
            <input className="el-input" defaultValue={b.name} maxLength={80} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== b.name && void patchBudget({ name: e.target.value.trim() })} />
          </label>
          <div>
            <span className="el-label">Type · status</span>
            <p className="text-sm py-2">
              {b.kind === "BUSINESS" ? "Business" : "Personal"} · {b.status === "ACTIVE" ? `Active since ${b.activatedAt ? new Date(b.activatedAt).toLocaleDateString() : ""}` : "Draft"} · starts {formatMonth(b.startMonth)} · {b.currency}
            </p>
          </div>
          <label>
            <span className="el-label">Estimated monthly {b.kind === "BUSINESS" ? "revenue" : "income"}</span>
            <input
              className="el-input el-amount"
              style={{ textAlign: "left" }}
              inputMode="decimal"
              defaultValue={minorToInput(b.estimatedIncome)}
              onBlur={(e) => {
                const v = e.target.value.trim() ? parseMinor(e.target.value) : null;
                if (e.target.value.trim() && v == null) return;
                if (v !== b.estimatedIncome) void patchBudget({ estimatedIncome: v });
              }}
            />
            <span className="text-xs el-muted">For reference only; your income items are what count.</span>
          </label>
          <label>
            <span className="el-label">Cash balance for the forecast</span>
            <input
              className="el-input el-amount"
              style={{ textAlign: "left" }}
              inputMode="decimal"
              defaultValue={minorToInput(b.cashBalance)}
              onBlur={(e) => {
                const v = e.target.value.trim() ? parseMinor(e.target.value) : null;
                if (e.target.value.trim() && v == null) return;
                if (v !== b.cashBalance) void patchBudget({ cashBalance: v, cashBalanceAsOf: v == null ? null : data.today });
              }}
            />
            <span className="text-xs el-muted">{data.bankBalances.length ? "Assigned bank accounts are used instead while connected." : b.cashBalanceAsOf ? `Entered for ${b.cashBalanceAsOf}.` : "Used when no bank account is assigned."}</span>
          </label>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={b.carryover} onChange={(e) => void patchBudget({ carryover: e.target.checked })} />
          <span>
            <b>Carry unused amounts forward</b>
            <span className="block el-muted">When on, what you didn&apos;t spend on an item adds to next month, and overspending reduces it. Off by default.</span>
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <button className="el-btn secondary" onClick={() => setVersions(true)}>
            Version history
          </button>
          {!archiveAsk ? (
            <button className="el-btn ghost" onClick={() => setArchiveAsk(true)}>
              Archive this budget
            </button>
          ) : (
            <Notice>
              Archiving hides this budget from the picker. Nothing is deleted.{" "}
              <button
                className="el-btn small danger"
                onClick={async () => {
                  if (await patchBudget({ status: "ARCHIVED" })) {
                    await refreshBudgets();
                    router.push("/stewardship");
                    location.reload();
                  }
                }}
              >
                Archive
              </button>{" "}
              <button className="el-btn small ghost" onClick={() => setArchiveAsk(false)}>
                Cancel
              </button>
            </Notice>
          )}
        </div>
      </section>

      <section className="el-card space-y-3">
        <h2 className="el-h2">Notes</h2>
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!noteText.trim()) return;
            if (await run("note.add", { body: noteText }, { noReload: true })) {
              setNoteText("");
              void loadNotes();
            }
          }}
        >
          <input className="el-input" placeholder="Assumptions, goals, reminders…" maxLength={4000} value={noteText} onChange={(e) => setNoteText(e.target.value)} aria-label="New note" />
          <button className="el-btn" type="submit">
            Add
          </button>
        </form>
        <ul className="text-sm space-y-2">
          {notes?.map((n) => (
            <li key={n.id} className="flex justify-between gap-2">
              <span>
                {n.body} <span className="el-muted text-xs">{new Date(n.createdAt).toLocaleDateString()}</span>
              </span>
              <button className="el-btn ghost small" onClick={async () => (await run("note.delete", { noteId: n.id }, { noReload: true })) && void loadNotes()}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="el-card space-y-2">
        <h2 className="el-h2">Foresight</h2>
        {!foresight ? (
          <p className="text-sm el-muted">Checking…</p>
        ) : !foresight.configured ? (
          <p className="text-sm el-muted">Not set up on this server. Add an Anthropic API key in the main Settings page to use it.</p>
        ) : (
          <>
            <p className="text-sm">
              {foresight.consented ? "On." : "Off."} When on, Foresight sends: {foresight.sends}
            </p>
            <button
              className="el-btn secondary small"
              onClick={async () => setForesight(await request("/api/stewardship/foresight", { method: "POST", body: JSON.stringify({ consent: !foresight.consented }) }))}
            >
              {foresight.consented ? "Turn off" : "Turn on"}
            </button>
          </>
        )}
      </section>

      <MigrationSection />
      <VersionsDialog open={versions} onClose={() => setVersions(false)} />
    </div>
  );
}

/** The Foundation → Stewardship reconciliation report, with retry and rollback. */
function MigrationSection() {
  const { refreshBudgets, reload } = useBudget();
  const [report, setReport] = useState<MigrationReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setReport((await request<{ report: MigrationReport }>("/api/stewardship/migration")).report);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const act = async (action: "apply" | "rollback") => {
    setBusy(true);
    try {
      await request("/api/stewardship/migration", { method: "POST", body: JSON.stringify({ action, confirm: true }) });
      setConfirm(false);
      await Promise.all([load(), refreshBudgets(), reload()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const pending = report ? Object.values(report.counts).reduce((s, c) => s + c.migrated + c.updated, 0) : 0;
  return (
    <section id="migration" className="el-card space-y-3">
      <h2 className="el-h2">Data from Foundation</h2>
      {error && <Notice tone="error">{error}</Notice>}
      {!report ? (
        <p className="text-sm el-muted">Checking…</p>
      ) : report.status === "nothing-to-migrate" ? (
        <p className="text-sm el-muted">There was no Foundation budget data to bring across.</p>
      ) : (
        <>
          <p className="text-sm">
            This is a dry run: it compares your original Foundation records with what&apos;s in Stewardship and changes nothing.{" "}
            {report.status === "blocked" ? <b className="el-loss">Blocked: totals don&apos;t reconcile.</b> : pending ? `${pending} record${pending === 1 ? "" : "s"} would be added or updated.` : "Everything is accounted for."}
          </p>
          {report.blockers.map((b) => (
            <Notice key={b} tone="error">
              {b}
            </Notice>
          ))}
          <div className="overflow-x-auto">
            <table className="el-table text-xs">
              <thead>
                <tr>
                  <th>Record type</th>
                  <th className="num">In Foundation</th>
                  <th className="num">Already brought across</th>
                  <th className="num">New or changed</th>
                  <th className="num">Needs review</th>
                  <th className="num">Kept in place</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(report.counts).map(([k, c]) => (
                  <tr key={k}>
                    <td>{k}</td>
                    <td className="num el-amount">{c.source}</td>
                    <td className="num el-amount">{c.unchanged}</td>
                    <td className="num el-amount">{c.migrated + c.updated}</td>
                    <td className="num el-amount">{c.review}</td>
                    <td className="num el-amount">{c.keptInPlace}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {report.totals.length > 0 && (
            <div className="overflow-x-auto">
              <table className="el-table text-xs">
                <thead>
                  <tr>
                    <th>Budget · group</th>
                    <th className="num">Foundation monthly total</th>
                    <th className="num">Confirmed</th>
                    <th className="num">Held for review</th>
                    <th className="num">Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {report.totals.map((t, i) => (
                    <tr key={i}>
                      <td>
                        {t.slot} · {t.group} · {t.currency}
                      </td>
                      <td className="num el-amount">{formatMoney(t.source)}</td>
                      <td className="num el-amount">{formatMoney(t.confirmed)}</td>
                      <td className="num el-amount">{formatMoney(t.heldForReview)}</td>
                      <td className={`num el-amount ${t.difference ? "el-loss" : ""}`}>{formatMoney(t.difference)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {report.exceptions.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer">{report.exceptions.length} exception{report.exceptions.length === 1 ? "" : "s"}</summary>
              <ul className="list-disc pl-5 mt-1 space-y-1 text-xs">
                {report.exceptions.map((x) => (
                  <li key={x.sourceTable + x.sourceId}>
                    {x.title}: {x.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div className="flex flex-wrap gap-2">
            {pending > 0 && report.status !== "blocked" && (
              <button className="el-btn small" disabled={busy} onClick={() => void act("apply")}>
                Bring across now
              </button>
            )}
            {!confirm ? (
              <button className="el-btn small ghost" onClick={() => setConfirm(true)}>
                Undo the migration
              </button>
            ) : (
              <Notice>
                Removes what the migration created in Stewardship, except anything you&apos;ve edited since. Your original Foundation records are never touched, so you can bring them across again.{" "}
                <button className="el-btn small danger" disabled={busy} onClick={() => void act("rollback")}>
                  Undo migration
                </button>{" "}
                <button className="el-btn small ghost" onClick={() => setConfirm(false)}>
                  Cancel
                </button>
              </Notice>
            )}
          </div>
        </>
      )}
    </section>
  );
}
