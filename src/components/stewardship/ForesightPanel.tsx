"use client";

/**
 * Ask Foresight: describe a change in words, review the proposed change list, then
 * accept any subset. Submitting a message never changes the budget.
 */
import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import type { ProposalDTO } from "@/lib/stewardship/proposals";
import { budgetAction, request } from "./api";
import { useBudget } from "./BudgetContext";
import { ProposalReview } from "./ProposalReview";
import { Notice } from "./ui";

interface Status {
  configured: boolean;
  consented: boolean;
  activityConsented?: boolean;
  activitySends?: string;
  allowance: { remaining: number; limit: number } | null;
  sends: string;
}

const EXAMPLE =
  "Hire a developer in March at $65,000 annually. Raise marketing 20% in February, remove last month's computer purchase from recurring expenses, and set monthly reserve contributions to $2,000.";

export function ForesightPanel({ onClose }: { onClose?: () => void }) {
  const { budgetId } = useBudget();
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<ProposalDTO | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    request<Status>("/api/stewardship/foresight")
      .then(setStatus)
      .catch((e) => setStatusError(e.message));
  }, []);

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
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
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
        <ProposalReview
          key={proposal.id}
          proposal={proposal}
          onChange={setProposal}
          onDone={(m) => {
            setDone(m);
            setPrompt("");
          }}
        />
      )}
    </section>
  );
}
