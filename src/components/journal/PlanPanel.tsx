"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, Link2, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { STRATEGY_TYPE_LABELS } from "@/lib/journal/labels";
import { tradeDirection, trendAlignment, type Bias } from "@/lib/journal/trend";

export interface PlanLeg {
  callPut: "CALL" | "PUT";
  side: "BUY" | "SELL";
  ratio: number;
  strike: number;
  expiration: string;
}

interface FillLeg {
  side: "BUY" | "SELL";
  quantity: number;
  strike: number | null;
  callPut: string | null;
  expiration: string | null;
  price?: number | null;
}

/** A Schwab fill that looks like the plan but isn't an exact match. */
export interface PlanSuggestion {
  instanceIds: string[];
  legs: FillLeg[];
  differences: string[];
  openedAt: string;
}

export interface Plan {
  id: string;
  symbol: string;
  status: "DRAFT" | "FILLED" | "NOT_TAKEN" | "EXPIRED";
  strategyType: string | null;
  legs: PlanLeg[];
  quantity: number;
  limitPrice: number;
  thesis: string | null;
  targetPrice: number | null;
  stopPrice: number | null;
  createdAt: string;
  filledAt: string | null;
  suggestion: PlanSuggestion | null;
  sectorEtf: string | null;
  sectorBias: Bias | null;
}

interface Candidate {
  key: string;
  strategyType: string | null;
  openedAt: string;
  instanceIds: string[];
  legs: FillLeg[];
}

const STATUS: Record<Plan["status"], { label: string; variant: "core" | "success" | "default" | "warning" }> = {
  DRAFT: { label: "Planned · waiting for the fill", variant: "core" },
  FILLED: { label: "Filled", variant: "success" },
  NOT_TAKEN: { label: "Not taken", variant: "default" },
  EXPIRED: { label: "Expired", variant: "warning" },
};
const day = (iso: string) => new Date(iso).toLocaleDateString([], { dateStyle: "medium" });
export const legLine = (l: { side: string; ratio?: number; quantity?: number; strike: number | null; callPut: string | null }) =>
  `${l.side === "SELL" ? "−" : "+"}${l.ratio ?? l.quantity ?? 1} ${l.strike ?? ""}${l.callPut === "CALL" ? "C" : "P"}`;

/**
 * A trade plan before its fill arrives: what was planned, and what to do with it.
 * When Schwab imports an exact match it links on its own; a close match shows here
 * to confirm, and "Link to a Schwab fill" picks one by hand.
 */
export function PlanPanel({ accountId, plan, onChanged }: { accountId: string; plan: Plan; onChanged: () => void }) {
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [error, setError] = useState("");

  const strategy = plan.strategyType ? (STRATEGY_TYPE_LABELS[plan.strategyType] ?? plan.strategyType) : "Custom";
  const expiry = [...new Set(plan.legs.map((l) => l.expiration))].sort();
  const status = STATUS[plan.status];
  const open = plan.status === "DRAFT";
  const direction = tradeDirection(plan.strategyType, plan.legs);
  const alignment = plan.sectorBias ? trendAlignment(direction, plan.sectorBias) : null;

  const toggleTaken = async () => {
    await fetch(`/api/accounts/${accountId}/plans/${plan.id}/not-taken`, { method: "POST" });
    onChanged();
  };
  const remove = async () => {
    setDeleting(true);
    const res = await fetch(`/api/accounts/${accountId}/plans/${plan.id}`, { method: "DELETE" });
    setDeleting(false);
    if (res.ok) router.push(`/accounts/${accountId}/journal`);
  };
  const loadCandidates = async () => {
    setError("");
    const res = await fetch(`/api/accounts/${accountId}/plans/${plan.id}/link`);
    setCandidates(res.ok ? await res.json() : []);
  };
  const link = async (key: string, instanceIds: string[]) => {
    setLinking(key);
    setError("");
    const res = await fetch(`/api/accounts/${accountId}/plans/${plan.id}/link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instanceIds }),
    });
    setLinking(null);
    if (!res.ok) return setError((await res.json().catch(() => ({}))).error ?? "Couldn't link that fill.");
    setCandidates(null);
    onChanged();
  };
  const dismissSuggestion = async () => {
    await fetch(`/api/accounts/${accountId}/plans/${plan.id}/link`, { method: "DELETE" });
    onChanged();
  };

  return (
    <>
      {open && plan.suggestion?.instanceIds?.length ? (
        <Card className="!p-4 border-accent/40 bg-accent/5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 text-sm">
              <p className="flex items-center gap-1.5 font-semibold">
                <Sparkles className="h-4 w-4 text-accent" /> Looks like this filled at Schwab on {day(plan.suggestion.openedAt)}
              </p>
              <p className="font-mono text-xs">{plan.suggestion.legs.map(legLine).join("  ")}</p>
              {plan.suggestion.differences.length > 0 && <p className="text-xs text-muted">Different from the plan: {plan.suggestion.differences.join(" · ")}</p>}
            </div>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => link("suggestion", plan.suggestion!.instanceIds)} loading={linking === "suggestion"}>
                Link
              </Button>
              <Button size="sm" variant="ghost" onClick={dismissSuggestion}>
                Not this one
              </Button>
            </div>
          </div>
        </Card>
      ) : null}

      <Card className="!p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold">{plan.symbol}</h1>
              <Badge variant="core">{strategy}</Badge>
              <Badge variant={status.variant}>{status.label}</Badge>
            </div>
            <p className="font-mono text-sm text-muted">{plan.legs.map(legLine).join("  ")}</p>
            <p className="text-sm text-muted">
              {plan.quantity} × {expiry.map((e) => day(`${e}T12:00:00Z`)).join(" / ")} · limit {Math.abs(plan.limitPrice).toFixed(2)} {plan.limitPrice >= 0 ? "credit" : "debit"} · planned {day(plan.createdAt)}
            </p>
            {(plan.targetPrice != null || plan.stopPrice != null) && (
              <p className="text-xs text-muted">
                {plan.targetPrice != null && `Target ${plan.targetPrice.toFixed(2)}`}
                {plan.targetPrice != null && plan.stopPrice != null && " · "}
                {plan.stopPrice != null && `Stop ${plan.stopPrice.toFixed(2)}`}
              </p>
            )}
            {plan.sectorEtf && plan.sectorBias && (
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-muted">
                  {plan.sectorEtf} was <span className="font-semibold text-foreground">{plan.sectorBias.toLowerCase()}</span> · {direction.toLowerCase()} trade
                </span>
                {alignment && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                      alignment === "WITH" ? "bg-success/10 text-success" : alignment === "AGAINST" ? "bg-danger/10 text-danger" : "bg-border text-muted"
                    }`}
                  >
                    {alignment === "WITH" ? "With the trend" : alignment === "AGAINST" ? "Against the trend" : "Neutral"}
                  </span>
                )}
              </p>
            )}
            {open && <p className="text-xs text-muted">Place it in thinkorswim; when Schwab reports the fill it joins this page on its own.</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {open && (
              <Button size="sm" variant="secondary" onClick={loadCandidates}>
                <Link2 className="h-3.5 w-3.5" /> Link to a Schwab fill
              </Button>
            )}
            {(open || plan.status === "NOT_TAKEN") && (
              <Button size="sm" variant="ghost" onClick={toggleTaken}>
                {open ? <Ban className="h-3.5 w-3.5" /> : <RotateCcw className="h-3.5 w-3.5" />}
                {open ? "Not taken" : "Reopen"}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)} aria-label="Delete plan">
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {candidates && (
          <div className="mt-4 space-y-2 rounded-xl border border-border bg-background p-3">
            <p className="text-sm font-semibold">Which Schwab fill carried out this plan?</p>
            {candidates.length === 0 ? (
              <p className="text-sm text-muted">No unlinked {plan.symbol} option fills in the last 10 days. Fills appear here after the next Schwab sync.</p>
            ) : (
              candidates.map((c) => (
                <div key={c.key} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm">
                  <div>
                    <span className="font-medium">{c.strategyType ? (STRATEGY_TYPE_LABELS[c.strategyType] ?? c.strategyType) : "Option"}</span>
                    <span className="ml-2 font-mono text-xs text-muted">{c.legs.map(legLine).join("  ")}</span>
                    <span className="ml-2 text-xs text-muted">{day(c.openedAt)}</span>
                  </div>
                  <Button size="sm" onClick={() => link(c.key, c.instanceIds)} loading={linking === c.key}>
                    Link
                  </Button>
                </div>
              ))
            )}
            <button type="button" onClick={() => setCandidates(null)} className="text-xs text-muted hover:text-foreground">
              Cancel
            </button>
          </div>
        )}
        {error && <p className="mt-2 text-xs text-danger">{error}</p>}
      </Card>

      <ConfirmDialog open={confirmDelete} title="Delete this plan?" loading={deleting} onConfirm={remove} onCancel={() => setConfirmDelete(false)}>
        The plan, its screenshots and its notes will be removed for good.
      </ConfirmDialog>
    </>
  );
}
