"use client";

/**
 * Recommendations from bank activity. Once there are synced transactions, Foresight can
 * read a payee summary and recommend line items under categories, with amounts and the
 * payees each one covers. Every recommendation starts checked; nothing is added until
 * the person applies them, and applied lines pick up their transactions.
 */
import { useCallback, useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import type { ProposalDTO } from "@/lib/stewardship/proposals";
import { budgetAction, request } from "./api";
import { useBudget } from "./BudgetContext";
import { ProposalReview } from "./ProposalReview";
import { Notice } from "./ui";

interface Status {
  configured: boolean;
  activityConsented: boolean;
  activitySends: string;
}
interface State {
  proposal: ProposalDTO | null;
  lastAnalyzedAt: string | null;
  unfiled: number;
  transactions: number;
  newSince: number;
}

export function ActivityRecommendations() {
  const { budgetId, data } = useBudget();
  const [status, setStatus] = useState<Status | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const txnCount = data?.transactions.length ?? 0;

  const load = useCallback(async () => {
    if (!budgetId) return;
    try {
      const [s, st] = await Promise.all([request<Status>("/api/stewardship/foresight"), budgetAction<State>(budgetId, "activity.state")]);
      setStatus(s);
      setState(st);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [budgetId]);

  useEffect(() => {
    void load();
  }, [load, txnCount]);

  const analyze = async (withConsent: boolean) => {
    if (!budgetId) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      if (withConsent)
        setStatus(
          await request<Status>("/api/stewardship/foresight", {
            method: "POST",
            body: JSON.stringify({ activityConsent: true }),
          }),
        );
      const r = await budgetAction<{ proposal: ProposalDTO }>(budgetId, "activity.analyze");
      setState((s) =>
        s
          ? {
              ...s,
              proposal: r.proposal,
              lastAnalyzedAt: r.proposal.createdAt,
              newSince: 0,
            }
          : s,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!state || !status || state.transactions === 0) return null;

  const proposal = state.proposal;
  return (
    <section className="el-card space-y-3" aria-labelledby="activity-recs-title">
      <h2 id="activity-recs-title" className="el-h2 flex items-center gap-2">
        <Sparkles size={16} aria-hidden style={{ color: "var(--el-gold)" }} /> Recommendations from your bank activity
      </h2>

      {!status.configured && (
        <Notice tone="info">Foresight isn&apos;t set up on this server yet (it needs an AI key in Settings). You can still use Suggest from history below, which doesn&apos;t use AI.</Notice>
      )}

      {status.configured && !proposal && (
        <div className="space-y-2 text-sm">
          <p>
            {state.lastAnalyzedAt
              ? state.newSince > 0
                ? `${state.newSince} new transaction${state.newSince === 1 ? "" : "s"} since the last analysis.`
                : "Foresight has already looked at this activity."
              : `You have ${state.transactions} transactions here. Foresight can read them and recommend line items, sorted into categories, with amounts based on what you actually spend.`}{" "}
            You review every recommendation before anything is added.
          </p>
          {!status.activityConsented && <p className="el-muted">What it sends to the AI provider: {status.activitySends}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button className="el-btn" disabled={busy} onClick={() => void analyze(!status.activityConsented)}>
              {busy ? "Reading your activity…" : status.activityConsented ? (state.lastAnalyzedAt ? "Analyze again" : "Analyze my transactions") : "Allow and analyze"}
            </button>
            {busy && <span className="text-xs el-muted">This can take up to a minute.</span>}
            {status.activityConsented && !busy && <span className="text-xs el-muted">After each sync with new activity, Foresight prepares recommendations on its own.</span>}
          </div>
        </div>
      )}

      {error && <Notice tone="error">{error}</Notice>}
      {done && <Notice tone="info">{done}</Notice>}

      {proposal && (
        <ProposalReview
          key={proposal.id}
          proposal={proposal}
          applyLabel="Add"
          onChange={(p) => setState((s) => (s ? { ...s, proposal: p && p.status === "open" ? p : null } : s))}
          onDone={(m) => {
            setDone(m);
            void load();
          }}
        />
      )}
    </section>
  );
}
