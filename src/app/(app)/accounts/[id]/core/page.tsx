"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Coins, Plus, Target, TrendingDown, Wallet } from "lucide-react";
import { Card, CardDescription, CardTitle } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { CoreStockCard, usd } from "@/components/core/CoreStockCard";
import { SpendPanel } from "@/components/core/SpendPanel";
import type { CoreStock, CoreSummary } from "@/lib/core/summary";

const GROUPS: { key: CoreStock["group"]; title: string; hint: string }[] = [
  { key: "BUILDING", title: "Building", hint: "Working toward a share goal, or holding." },
  { key: "GOAL_REACHED", title: "Goal reached", hint: "Their premium is free to build another position." },
  { key: "EXITING", title: "Exiting", hint: "Winding down. Premium still counts until they're called away." },
];

export default function CorePremiumPage() {
  const params = useParams();
  const accountId = params.id as string;
  const [summary, setSummary] = useState<CoreSummary | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/accounts/${accountId}/core`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to load core stocks");
      setSummary(data);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load core stocks");
    }
  }, [accountId]);

  useEffect(() => {
    load();
  }, [load]);

  if (!summary) {
    return error ? (
      <p className="text-sm text-danger">{error}</p>
    ) : (
      <div className="space-y-4">
        <div className="animate-pulse h-24 bg-card rounded-xl" />
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="animate-pulse h-80 bg-card rounded-xl" />
          <div className="animate-pulse h-80 bg-card rounded-xl" />
        </div>
      </div>
    );
  }

  const { totals } = summary;
  const past = summary.stocks.filter((s) => s.group === "PAST");

  return (
    <div className="space-y-8">
      <div className="flex items-center gap-3">
        <Link href={`/accounts/${accountId}`}>
          <Button variant="ghost" size="sm" aria-label="Back to account">
            <ArrowLeft className="w-4 h-4" />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold">Core Premium</h1>
          <p className="text-muted text-sm">
            Wheel income from your core stocks: covered and naked calls, puts, credit spreads and dividends. Every dollar lowers what the shares cost you.
          </p>
        </div>
      </div>

      {error && <p className="text-sm text-danger">{error}</p>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Stat icon={Wallet} label="Premium to spend" value={usd(totals.available)} />
        <Stat icon={Coins} label="Wheel income" value={usd(totals.incomeAllTime)} sub={`${usd(totals.incomeThisYear)} this year`} />
        <Stat icon={Target} label="Shares paid with premium" value={totals.premiumShares.toLocaleString("en-US", { maximumFractionDigits: 2 })} />
        <Stat icon={TrendingDown} label="Lowered your cost by" value={usd(totals.costLowered)} sub="on stocks you hold" />
      </div>

      <SpendPanel accountId={accountId} summary={summary} onChange={load} />

      {summary.stocks.length === 0 && (
        <Card>
          <CardTitle>No core stocks yet</CardTitle>
          <CardDescription>Mark a stock core below to count its covered calls, puts, credit spreads and dividends as wheel income.</CardDescription>
        </Card>
      )}

      {GROUPS.map((g) => {
        const stocks = summary.stocks.filter((s) => s.group === g.key);
        if (!stocks.length) return null;
        return (
          <section key={g.key} className="space-y-3">
            <div>
              <h2 className="text-lg font-semibold">{g.title}</h2>
              <p className="text-xs text-muted">{g.hint}</p>
            </div>
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {stocks.map((s) => (
                <CoreStockCard key={s.underlyingId} accountId={accountId} stock={s} onChange={load} />
              ))}
            </div>
          </section>
        );
      })}

      <AddCoreStock accountId={accountId} notCore={summary.notCore} onAdded={load} />

      {past.length > 0 && (
        <section className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold">Past positions</h2>
            <p className="text-xs text-muted">Exited and fully closed. What each made, shares and wheel income together.</p>
          </div>
          <Card className="!p-0">
            <ul className="divide-y divide-border text-sm">
              {past.map((s) => (
                <li key={s.underlyingId} className="flex items-center justify-between gap-3 px-4 py-3">
                  <span className="font-semibold">{s.symbol}</span>
                  <span className="text-muted tabular-nums">Wheel income {usd(s.income.total)}</span>
                  <span className={`tabular-nums font-medium ${(s.cost.result ?? 0) >= 0 ? "text-success" : "text-danger"}`}>{usd(s.cost.result ?? 0)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}
    </div>
  );
}

function Stat({ icon: Icon, label, value, sub }: { icon: typeof Coins; label: string; value: string; sub?: string }) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-muted text-xs mb-1">
        <Icon className="w-3.5 h-3.5" />
        {label}
      </div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-muted tabular-nums">{sub}</div>}
    </Card>
  );
}

/** Mark a stock core: one you hold, or one you're selling puts on to get into. */
function AddCoreStock({ accountId, notCore, onAdded }: { accountId: string; notCore: CoreSummary["notCore"]; onAdded: () => void }) {
  const [symbol, setSymbol] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  const add = async (sym: string) => {
    setBusy(sym);
    setError("");
    const res = await fetch(`/api/accounts/${accountId}/core`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: sym }),
    });
    setBusy(null);
    if (!res.ok) return setError((await res.json().catch(() => ({}))).error ?? "Couldn't add that stock");
    setSymbol("");
    onAdded();
  };

  return (
    <Card className="space-y-3">
      <div>
        <CardTitle>Add a core stock</CardTitle>
        <CardDescription>Including one you don&apos;t own yet and are selling puts to get into. Its past wheel trades are counted.</CardDescription>
      </div>
      {notCore.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted">You hold:</span>
          {notCore.map((n) => (
            <Button key={n.underlyingId} size="sm" variant="secondary" loading={busy === n.symbol} onClick={() => add(n.symbol)}>
              <Plus className="h-3.5 w-3.5" /> {n.symbol} <span className="text-muted">({n.shares.toLocaleString()})</span>
            </Button>
          ))}
        </div>
      )}
      <form
        className="flex items-start gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (symbol.trim()) add(symbol.trim().toUpperCase());
        }}
      >
        <div className="w-40">
          <Input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} placeholder="Ticker, e.g. KO" aria-label="Ticker to mark core" />
        </div>
        <Button type="submit" size="sm" loading={busy === symbol.trim().toUpperCase() && !!symbol.trim()} disabled={!symbol.trim()}>
          Mark core
        </Button>
      </form>
      {error && <p className="text-xs text-danger">{error}</p>}
    </Card>
  );
}
