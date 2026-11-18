"use client";

import { useState } from "react";
import { Card, CardDescription, CardTitle } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { drawOldestFirst } from "@/lib/core/math";
import type { CoreSummary, UnpaidBuy } from "@/lib/core/summary";
import { usd } from "./CoreStockCard";

const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/**
 * Buys synced from Schwab that premium hasn't paid for yet. Tagging one draws on
 * the oldest premium first; the split can be changed before saving.
 */
export function SpendPanel({ accountId, summary, onChange }: { accountId: string; summary: CoreSummary; onChange: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const available = summary.totals.available;
  if (!summary.unpaidBuys.length) return null;

  return (
    <Card className="space-y-4">
      <div>
        <CardTitle>Spend premium</CardTitle>
        <CardDescription>
          {available > 0
            ? `You have ${usd(available)} of premium to spend. Did premium pay for any of these buys?`
            : "No premium to spend right now. Recent buys show here so you can tag them once premium comes in."}
        </CardDescription>
      </div>
      <ul className="space-y-2">
        {summary.unpaidBuys.map((b) => (
          <li key={b.lotId} className="rounded-lg border border-border">
            <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{b.symbol}</span>
                {!b.isCore && <Badge>Not core yet</Badge>}
                <span className="text-muted tabular-nums">
                  {num(b.shares)} @ {usd(b.pricePerShare)} · {day(b.acquiredAt)} · {usd(b.unpaid)}
                </span>
              </div>
              {open !== b.lotId && (
                <Button size="sm" variant="secondary" disabled={available <= 0} onClick={() => setOpen(b.lotId)}>
                  Paid with premium
                </Button>
              )}
            </div>
            {open === b.lotId && (
              <PayForm
                accountId={accountId}
                buy={b}
                sources={summary.sources}
                onDone={() => {
                  setOpen(null);
                  onChange();
                }}
                onCancel={() => setOpen(null)}
              />
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function PayForm({
  accountId,
  buy,
  sources,
  onDone,
  onCancel,
}: {
  accountId: string;
  buy: UnpaidBuy;
  sources: CoreSummary["sources"];
  onDone: () => void;
  onCancel: () => void;
}) {
  const total = sources.reduce((s, x) => s + x.available, 0);
  const start = Math.min(buy.unpaid, total);
  const [split, setSplit] = useState<Record<string, string>>(() =>
    Object.fromEntries(drawOldestFirst(sources, start).map((d) => [d.underlyingId, d.amount.toFixed(2)]))
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const amount = Object.values(split).reduce((s, v) => s + (Number(v) || 0), 0);
  const tooMuch = amount > buy.unpaid + 0.004;

  const save = async () => {
    setSaving(true);
    setError("");
    const res = await fetch(`/api/accounts/${accountId}/core/spend`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "PAY_FOR_LOT",
        lotId: buy.lotId,
        split: Object.fromEntries(Object.entries(split).map(([k, v]) => [k, Number(v) || 0])),
      }),
    });
    setSaving(false);
    if (!res.ok) return setError((await res.json().catch(() => ({}))).error ?? "Couldn't record that");
    onDone();
  };

  return (
    <div className="space-y-3 border-t border-border bg-background/40 px-3 py-3">
      <p className="text-xs text-muted">
        Oldest premium first. Change the amounts to draw from different stocks.
        {!buy.isCore && ` ${buy.symbol} becomes a core stock.`}
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {sources.map((s) => (
          <div key={s.underlyingId} className="flex items-center gap-2">
            <span className="w-28 shrink-0 text-sm">
              {s.symbol} <span className="text-xs text-muted">({usd(s.available)})</span>
            </span>
            <Input
              type="number"
              min={0}
              max={s.available}
              step="0.01"
              value={split[s.underlyingId] ?? ""}
              placeholder="0.00"
              onChange={(e) => setSplit((prev) => ({ ...prev, [s.underlyingId]: e.target.value }))}
              aria-label={`From ${s.symbol} premium`}
            />
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`text-sm tabular-nums ${tooMuch ? "text-danger" : "text-muted"}`}>
          {usd(amount)} of {usd(buy.unpaid)} ≈ {num(amount / buy.pricePerShare)} shares
          {tooMuch && " · more than the purchase"}
        </span>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" onClick={save} loading={saving} disabled={amount <= 0 || tooMuch}>
            Save
          </Button>
        </div>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
