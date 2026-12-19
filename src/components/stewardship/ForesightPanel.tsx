"use client";

/**
 * Ask Foresight: describe a change in words, review the proposed change list, then
 * accept any subset. Submitting a message never changes the budget.
 */
import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import type { ProposalDTO } from "@/lib/stewardship/proposals";
import { formatMoney, parseMinor, minorToInput } from "@/lib/stewardship/money";
import { formatMonth } from "@/lib/stewardship/months";
import { ApiError, budgetAction, request } from "./api";
import { useBudget } from "./BudgetContext";
import { Notice } from "./ui";

interface Status {
  configured: boolean;
  consented: boolean;
  allowance: { remaining: number; limit: number } | null;
  sends: string;
}

const EXAMPLE =
  "Hire a developer in March at $65,000 annually. Raise marketing 20% in February, remove last month's computer purchase from recurring expenses, and set monthly reserve contributions to $2,000.";

export function ForesightPanel({ onClose }: { onClose?: () => void }) {
  const { budgetId, run, data } = useBudget();
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<ProposalDTO | null>(null);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [edits, setEdits] = useState<Record<string, { amount?: number; startMonth?: string }>>({});
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    request<Status>("/api/stewardship/foresight")
      .then(setStatus)
      .catch((e) => setStatusError(e.message));
  }, []);

  // A proposal is stale as soon as the budget's revision moves past the one it was made from.
  const stale = !!proposal && proposal.status === "open" && (proposal.stale || (data != null && data.budget.revision !== proposal.baseRevision));

  const consent = async (on: boolean) => {
    try {
      setStatus(await request<Status>("/api/stewardship/foresight", { method: "POST", body: JSON.stringify({ consent: on }) }));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const ask = async () => {
    if (!budgetId || prompt.trim().length < 3) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await budgetAction<{ proposal: ProposalDTO }>(budgetId, "proposal.foresight", { prompt });
      setProposal(r.proposal);
      setAccepted(new Set(r.proposal.changes.filter((c) => !c.blocked).map((c) => c.id)));
      setEdits({});
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const recalc = async () => {
    if (!budgetId || !proposal) return;
    setBusy(true);
    try {
      const r = await budgetAction<{ proposal: ProposalDTO }>(budgetId, "proposal.recalculate", { proposalId: proposal.id });
      setProposal(r.proposal);
      setAccepted((a) => new Set([...a].filter((id) => !r.proposal.changes.find((c) => c.id === id)?.blocked)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!proposal) return;
    setBusy(true);
    setError(null);
    try {
      const r = await run<{ proposal: ProposalDTO }>("proposal.apply", { proposalId: proposal.id, acceptedIds: [...accepted], edits }, { throws: true });
      setDone(`Applied ${accepted.size} change${accepted.size === 1 ? "" : "s"}. Everything else stayed as it was.`);
      setProposal(r?.proposal ?? null);
      setPrompt("");
    } catch (e) {
      const err = e as ApiError;
      setError(err.code === "STALE" ? "The budget changed after this proposal was made. Recalculate it, review the numbers, then apply." : err.message);
    } finally {
      setBusy(false);
    }
  };

  const decline = async (reject: boolean) => {
    if (proposal && budgetId) await budgetAction(budgetId, "proposal.cancel", { proposalId: proposal.id, reject }).catch(() => undefined);
    setProposal(null);
    setDone(reject ? "Proposal rejected. Nothing changed." : "Cancelled. Nothing changed.");
  };

  return (
    <section className="el-card space-y-3" aria-labelledby="foresight-title">
      <div className="flex items-center justify-between gap-2">
        <h2 id="foresight-title" className="el-h2 flex items-center gap-2">
          <Sparkles size={16} aria-hidden style={{ color: "var(--el-gold)" }} /> Ask Foresight
        </h2>
        {onClose && (
          <button className="el-btn ghost small" onClick={onClose}>
            Close
          </button>
        )}
      </div>
      {statusError && <Notice tone="error">{statusError}</Notice>}
      {!status && !statusError && <p className="text-sm el-muted">Checking Foresight…</p>}
      {status && !status.configured && (
        <Notice tone="info">
          Foresight isn&apos;t set up on this server yet (it needs an AI key in Settings). Everything else works without it: edit the table directly, or use Suggest from history.
        </Notice>
      )}
      {status?.configured && !status.consented && (
        <div className="space-y-2 text-sm">
          <p>Foresight turns a request in your own words into a list of proposed changes. You review every change before anything is saved.</p>
          <p className="el-muted">What it sends to the AI provider: {status.sends}</p>
          <button className="el-btn" onClick={() => void consent(true)}>
            Turn on Foresight
          </button>
        </div>
      )}
      {status?.configured && status.consented && (
        <>
          <label className="block">
            <span className="el-label">What would you like to change?</span>
            <textarea className="el-textarea" rows={3} maxLength={1500} placeholder={EXAMPLE} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button className="el-btn" disabled={busy || prompt.trim().length < 3} onClick={() => void ask()}>
              {busy && !proposal ? "Preparing…" : "Preview changes"}
            </button>
            <span className="text-xs el-muted">Nothing changes until you apply it.{status.allowance ? ` ${status.allowance.remaining} requests left this month.` : ""}</span>
            <button className="el-link text-xs ml-auto" onClick={() => void consent(false)}>
              Turn off Foresight
            </button>
          </div>
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {done && <Notice tone="info">{done}</Notice>}

      {proposal && proposal.status === "open" && (
        <div className="space-y-3">
          {proposal.explanation && <p className="text-sm whitespace-pre-line">{proposal.explanation}</p>}
          {stale && (
            <Notice>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>The budget changed after this proposal was made. Recalculate before applying.</span>
                <button className="el-btn small secondary" disabled={busy} onClick={() => void recalc()}>
                  Recalculate
                </button>
              </div>
            </Notice>
          )}
          {proposal.changes.length === 0 && <Notice tone="info">No changes were proposed.</Notice>}
          <ul className="space-y-2">
            {proposal.changes.map((c) => {
              const editable = "amount" in c.spec;
              const e = edits[c.id] ?? {};
              return (
                <li key={c.id} className="el-card" style={{ padding: 12 }}>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-1"
                      disabled={!!c.blocked}
                      checked={accepted.has(c.id)}
                      onChange={(ev) =>
                        setAccepted((s) => {
                          const n = new Set(s);
                          if (ev.target.checked) n.add(c.id);
                          else n.delete(c.id);
                          return n;
                        })
                      }
                    />
                    <span className="flex-1">
                      <span className="font-bold block">{c.label}</span>
                      <span className="text-sm el-amount block" style={{ textAlign: "left" }}>
                        {formatMoney(c.before, { missing: "not set" })} → {formatMoney(e.amount ?? c.after, { missing: "—" })}
                        {c.startMonth ? ` from ${formatMonth(e.startMonth ?? c.startMonth)}` : ""}
                      </span>
                      <span className="text-xs block mt-1">
                        Monthly cash impact: <span className="el-amount">{formatMoney(c.monthlyCashImpact, { sign: true })}</span>
                      </span>
                      {c.assumption && <span className="text-xs el-muted block">Assumption: {c.assumption}</span>}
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
                            if (v != null) setEdits((x) => ({ ...x, [c.id]: { ...x[c.id], amount: v } }));
                          }}
                        />
                      </label>
                      {c.startMonth && (
                        <label className="text-xs">
                          <span className="el-label">Starts</span>
                          <input className="el-input compact" type="month" defaultValue={c.startMonth} onBlur={(ev) => /^\d{4}-\d{2}$/.test(ev.target.value) && setEdits((x) => ({ ...x, [c.id]: { ...x[c.id], startMonth: ev.target.value } }))} />
                        </label>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button className="el-btn" disabled={busy || stale || accepted.size === 0} onClick={() => void apply()}>
              Apply {accepted.size} selected
            </button>
            <button className="el-btn secondary" disabled={busy} onClick={() => void decline(true)}>
              Reject all
            </button>
            <button className="el-btn ghost" disabled={busy} onClick={() => void decline(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
