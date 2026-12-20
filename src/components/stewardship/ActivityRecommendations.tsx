"use client";

/**
 * Recommendations from bank activity. Once there are synced transactions, Foresight can
 * read a payee summary and recommend line items under categories, with amounts and the
 * payees each one covers. When it can't tell what a payee is for, it asks; answers and
 * notes are remembered for later analyses. Every recommendation starts checked; nothing
 * is added until the person applies them, and applied lines pick up their transactions.
 */
import { useCallback, useEffect, useState } from "react";
import { Sparkles, X } from "lucide-react";
import type { ProposalDTO } from "@/lib/stewardship/proposals";
import { formatMoney } from "@/lib/stewardship/money";
import { formatDay } from "@/lib/stewardship/months";
import { budgetAction, request } from "./api";
import { useBudget } from "./BudgetContext";
import { ProposalReview } from "./ProposalReview";
import { Notice } from "./ui";

interface Status {
  configured: boolean;
  activityConsented: boolean;
  activitySends: string;
}
interface Note {
  id: string;
  payeeKey: string;
  label: string;
  note: string;
}
/** A recent payment shown beside a question, so you can tell which one it means. */
interface QuestionTxn {
  date: string;
  amount: number;
  description: string;
  account: string | null;
  payee: string;
}
type ActivityProposal = Omit<ProposalDTO, "questions"> & { questions: (ProposalDTO["questions"][number] & { transactions?: QuestionTxn[] })[] };
interface State {
  proposal: ActivityProposal | null;
  lastAnalyzedAt: string | null;
  unfiled: number;
  transactions: number;
  newSince: number;
  notes: Note[];
}

const CONTEXT_KEY = "_context";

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

  /** Run the analysis, first saving any answers and notes so it uses them. */
  const analyze = async (opts: { withConsent?: boolean; answers?: { questionId: string; answer: string }[]; context?: string } = {}) => {
    if (!budgetId) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      if (opts.withConsent) setStatus(await request<Status>("/api/stewardship/foresight", { method: "POST", body: JSON.stringify({ activityConsent: true }) }));
      if (opts.answers || opts.context !== undefined) await budgetAction(budgetId, "activity.answer", { proposalId: state?.proposal?.id, answers: opts.answers, context: opts.context, reanalyze: true });
      else await budgetAction(budgetId, "activity.analyze");
      // Reload rather than use the reply: the state carries each question's payments.
      setState(await budgetAction<State>(budgetId, "activity.state"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const forget = async (noteId: string) => {
    if (!budgetId) return;
    try {
      const r = await budgetAction<{ notes: Note[] }>(budgetId, "activity.note.delete", { noteId });
      setState((s) => (s ? { ...s, notes: r.notes } : s));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!state || !status || state.transactions === 0) return null;

  const proposal = state.proposal;
  const context = state.notes.find((n) => n.payeeKey === CONTEXT_KEY)?.note ?? "";
  const payeeNotes = state.notes.filter((n) => n.payeeKey !== CONTEXT_KEY);
  const canRun = status.configured && status.activityConsented;

  return (
    <section className="el-card space-y-3" aria-labelledby="activity-recs-title" aria-busy={busy}>
      <h2 id="activity-recs-title" className="el-h2 flex items-center gap-2">
        <Sparkles size={16} aria-hidden style={{ color: "var(--el-gold)" }} /> Recommendations from your bank activity
      </h2>

      {!status.configured && <Notice tone="info">Foresight isn&apos;t set up on this server yet (it needs an AI key in Settings). You can still use Suggest from history below, which doesn&apos;t use AI.</Notice>}

      {status.configured && !proposal && (
        <div className="space-y-2 text-sm">
          <p>
            {state.lastAnalyzedAt
              ? state.newSince > 0
                ? `${state.newSince} new transaction${state.newSince === 1 ? "" : "s"} since the last analysis.`
                : "Foresight has already looked at this activity."
              : `You have ${state.transactions} transactions here. Foresight can read them and recommend line items, sorted into categories, with amounts based on what you actually spend.`}{" "}
            It asks when it can&apos;t tell what something is for, and you review every recommendation before anything is added.
          </p>
          {!status.activityConsented && <p className="el-muted">What it sends to the AI provider: {status.activitySends}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button className="el-btn" disabled={busy} onClick={() => void analyze({ withConsent: !status.activityConsented })}>
              {busy ? "Reading your activity…" : status.activityConsented ? (state.lastAnalyzedAt ? "Analyze again" : "Analyze my transactions") : "Allow and analyze"}
            </button>
            {busy && <span className="text-xs el-muted">This can take a minute or two.</span>}
            {status.activityConsented && !busy && <span className="text-xs el-muted">After each sync with new activity, Foresight prepares recommendations on its own.</span>}
          </div>
        </div>
      )}

      {canRun && <WhatToKnow key={`notes-${context}`} initial={context} notes={payeeNotes} busy={busy} onForget={(id) => void forget(id)} onSave={(text) => void analyze({ context: text })} />}

      {error && <Notice tone="error">{error}</Notice>}
      {done && <Notice tone="info">{done}</Notice>}

      {proposal && proposal.questions.length > 0 && <Questions key={`questions-${proposal.id}`} proposal={proposal} busy={busy} onSubmit={(answers) => void analyze({ answers })} />}

      {proposal && (
        <ProposalReview
          key={`review-${proposal.id}`}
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

/** Foresight's questions, each with likely answers and room for your own. */
function Questions({ proposal, busy, onSubmit }: { proposal: ActivityProposal; busy: boolean; onSubmit: (answers: { questionId: string; answer: string }[]) => void }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const answers = proposal.questions.map((q) => ({ questionId: q.id, answer: picked[q.id] === "__other" ? (other[q.id] ?? "").trim() : (picked[q.id] ?? "") })).filter((a) => a.answer);
  return (
    <div className="el-notice space-y-3" style={{ padding: 12 }}>
      <div>
        <h3 className="font-bold">A few questions so these are right</h3>
        <p className="text-sm">The recommendations below are Foresight&apos;s best guesses. Answer what you can and it will update them. Your answers are remembered for next time.</p>
      </div>
      {proposal.questions.map((q) => (
        <fieldset key={q.id} className="space-y-1 text-sm">
          <legend className="font-bold">{q.question}</legend>
          <p className="text-xs el-muted">About: {q.payees.map((p) => p.label).join(", ")}</p>
          {q.transactions && q.transactions.length > 0 && (
            <ul className="text-xs el-muted" aria-label="Recent payments">
              {q.transactions.map((t, i) => (
                <li key={i} className="tabular-nums">
                  {formatDay(t.date, true)} · {formatMoney(Math.abs(t.amount))} {t.amount > 0 ? "in" : "out"} · {t.description}
                  {t.account ? ` · ${t.account}` : ""}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {q.options.map((o) => (
              <label key={o} className="flex items-center gap-1.5">
                <input type="radio" name={`${proposal.id}-${q.id}`} checked={picked[q.id] === o} onChange={() => setPicked((x) => ({ ...x, [q.id]: o }))} /> {o}
              </label>
            ))}
            <label className="flex items-center gap-1.5">
              <input type="radio" name={`${proposal.id}-${q.id}`} checked={picked[q.id] === "__other"} onChange={() => setPicked((x) => ({ ...x, [q.id]: "__other" }))} /> Something else
            </label>
          </div>
          {picked[q.id] === "__other" && (
            <input className="el-input compact" style={{ maxWidth: 420 }} aria-label={`Your answer: ${q.question}`} maxLength={300} placeholder="e.g. Our card for groceries (about 70%) and gas" value={other[q.id] ?? ""} onChange={(e) => setOther((x) => ({ ...x, [q.id]: e.target.value }))} />
          )}
        </fieldset>
      ))}
      <button className="el-btn" disabled={busy || answers.length === 0} onClick={() => onSubmit(answers)}>
        {busy ? "Updating…" : `Save ${answers.length || ""} answer${answers.length === 1 ? "" : "s"} and update recommendations`}
      </button>
    </div>
  );
}

/** Notes for Foresight about your accounts, and what it remembers from your answers. */
function WhatToKnow({ initial, notes, busy, onSave, onForget }: { initial: string; notes: Note[]; busy: boolean; onSave: (text: string) => void; onForget: (id: string) => void }) {
  const [text, setText] = useState(initial);
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-bold">Tell Foresight about your accounts{notes.length || initial ? ` (${notes.length + (initial ? 1 : 0)} saved)` : ""}</summary>
      <div className="space-y-2 mt-2">
        <label className="block">
          <span className="el-label">Anything it should know</span>
          <textarea
            className="el-textarea"
            rows={3}
            maxLength={1000}
            placeholder="e.g. Our store card is for groceries and gas. The credit union payment is the HELOC. The bank loan is the car."
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <button className="el-btn small secondary" disabled={busy || text.trim() === initial.trim()} onClick={() => onSave(text)}>
          {busy ? "Updating…" : "Save and update recommendations"}
        </button>
        {notes.length > 0 && (
          <div>
            <span className="el-label">Remembered from your answers</span>
            <ul className="space-y-1">
              {notes.map((n) => (
                <li key={n.id} className="flex items-start gap-2">
                  <span className="flex-1">
                    <b>{n.label}:</b> {n.note}
                  </span>
                  <button className="el-btn ghost small" style={{ padding: 2 }} aria-label={`Forget the note about ${n.label}`} onClick={() => onForget(n.id)}>
                    <X size={14} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}
