"use client";

/**
 * Connected sources for the selected budget. Each provider shows what it reads, its
 * status and last sync. Accounts and teams are assigned to a budget one by one: a
 * connection never adds every account automatically.
 */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { ProviderId, ProviderInfo, ProviderSource } from "@/lib/stewardship/providers";
import { formatMoney } from "@/lib/stewardship/money";
import { addMonthsYm } from "@/lib/stewardship/months";
import { budgetAction, request } from "./api";
import { useBudget } from "./BudgetContext";
import { Notice } from "./ui";

type Provider = ProviderInfo & { connected: boolean; status: string; lastSyncAt: string | null; lastError: string | null; available: boolean };
interface Assignment {
  id: string;
  provider: ProviderId;
  externalId: string;
  label: string;
  since: string | null;
  lastSyncAt: string | null;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never");

export function ConnectionsPanel({ only }: { only?: ProviderId[] }) {
  const { budgetId, reload, data } = useBudget();
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [recsReady, setRecsReady] = useState(false);

  const load = useCallback(async () => {
    try {
      const [p, a] = await Promise.all([
        request<{ providers: Provider[] }>("/api/stewardship/connections"),
        budgetId ? budgetAction<{ assignments: Assignment[] }>(budgetId, "sources.list") : Promise.resolve({ assignments: [] }),
      ]);
      setProviders(p.providers);
      setAssignments(a.assignments);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [budgetId]);

  useEffect(() => {
    void load();
  }, [load]);

  const sync = async () => {
    if (!budgetId) return;
    setSyncing(true);
    setSyncResult(null);
    try {
      const r = await budgetAction<{ added: number; updated: number; removed: number; filed: number; invoices: number; unreadableInvoices: number; errors: string[] }>(budgetId, "sync");
      const summary = [
        `${r.added} new, ${r.updated} updated${r.removed ? `, ${r.removed} cancelled records removed` : ""}${r.invoices ? `, ${r.invoices} invoices` : ""}.`,
        r.filed ? `${r.filed} filed under the same lines as earlier ones from those payees.` : "",
        r.unreadableInvoices ? `${r.unreadableInvoices} invoice totals couldn't be read and aren't counted.` : "",
        ...r.errors,
      ];
      setSyncResult(summary.filter(Boolean).join(" "));
      await Promise.all([load(), reload()]);
      // With permission, Foresight prepares recommendations from meaningful new activity.
      if (r.added > 0) {
        setSyncResult([...summary, "Foresight is reading the new activity…"].filter(Boolean).join(" "));
        const a = await budgetAction<{ ran: boolean; proposal?: { changes: unknown[] } }>(budgetId, "activity.analyze", { auto: true }).catch(() => null);
        setSyncResult(
          [...summary, a?.ran && a.proposal ? `Foresight prepared ${a.proposal.changes.length} recommendations. Review them in Review & Customize.` : ""].filter(Boolean).join(" ")
        );
        if (a?.ran) setRecsReady(true);
      }
    } catch (e) {
      setSyncResult((e as Error).message);
    } finally {
      setSyncing(false);
    }
  };

  if (error) return <Notice tone="error">{error}</Notice>;
  if (!providers) return <p className="text-sm el-muted">Loading connections…</p>;
  const list = providers.filter((p) => !only || only.includes(p.id));

  return (
    <div className="space-y-4">
      {assignments.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button className="el-btn secondary" disabled={syncing} onClick={() => void sync()}>
            {syncing ? "Syncing…" : "Sync now"}
          </button>
          {syncResult && (
            <span className="text-sm" role="status">
              {syncResult}
              {recsReady && (
                <>
                  {" "}
                  <Link className="el-link" href="/stewardship/review">
                    Review recommendations
                  </Link>
                </>
              )}
            </span>
          )}
        </div>
      )}
      {list.map((p) => (
        <ProviderCard key={p.id} p={p} assignments={assignments.filter((a) => a.provider === p.id)} budgetStart={data?.budget.startMonth} onChange={load} />
      ))}
    </div>
  );
}

function ProviderCard({ p, assignments, budgetStart, onChange }: { p: Provider; assignments: Assignment[]; budgetStart?: string; onChange: () => Promise<void> }) {
  const { budgetId } = useBudget();
  const [token, setToken] = useState("");
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sources, setSources] = useState<ProviderSource[] | null>(null);
  const defaultSince = `${addMonthsYm(budgetStart ?? new Date().toISOString().slice(0, 7), -6)}-01`;
  const [since, setSince] = useState(defaultSince);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const loadSources = useCallback(async () => {
    try {
      setSources((await request<{ sources: ProviderSource[] }>(`/api/stewardship/connections/${p.id}`)).sources);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [p.id]);

  useEffect(() => {
    if (p.connected) void loadSources();
  }, [p.connected, loadSources]);

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await request<{ sources: ProviderSource[] }>("/api/stewardship/connections", { method: "POST", body: JSON.stringify({ provider: p.id, token }) });
      setToken("");
      setSources(r.sources);
      await onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const assign = async (s: ProviderSource) => {
    if (!budgetId) return;
    try {
      await budgetAction(budgetId, "sources.assign", { provider: p.id, externalId: s.externalId, label: s.label, since });
      await onChange();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const unassign = async (a: Assignment) => {
    if (!budgetId) return;
    await budgetAction(budgetId, "sources.unassign", { assignmentId: a.id }).catch((e) => setError(e.message));
    await onChange();
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      await request(`/api/stewardship/connections?provider=${p.id}`, { method: "DELETE" });
      setSources(null);
      setConfirmDisconnect(false);
      await onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="el-card space-y-3" aria-labelledby={`prov-${p.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id={`prov-${p.id}`} className="el-h2">
            {p.label}
          </h3>
          <p className="text-sm el-muted">{p.contributes}</p>
        </div>
        <span className={`el-chip ${p.status === "error" ? "warn" : ""}`}>
          {!p.available ? "Unavailable" : p.connected ? (p.status === "error" ? "Needs attention" : "Connected") : p.status === "disconnected" ? "Disconnected" : "Not connected"}
        </span>
      </div>
      <div className="text-sm">
        <span className="font-bold">Reads (read-only): </span>
        {p.reads.join("; ")}.
      </div>
      {p.connected && (
        <p className="text-xs el-muted">
          Last successful sync: {when(p.lastSyncAt)}. {p.backgroundRefresh}
        </p>
      )}
      {p.lastError && <Notice tone="error">{p.lastError} Reconnect with a new key if the old one was revoked.</Notice>}
      {error && <Notice tone="error">{error}</Notice>}

      {!p.available && (
        <Notice tone="info">
          Connections are turned off on this server because no encryption key is configured (TOKEN_ENCRYPTION_KEY). Keys are never stored unencrypted. You can still import a spreadsheet or enter amounts by hand.
        </Notice>
      )}

      {p.available && !p.connected && (
        <form onSubmit={connect} className="space-y-2">
          <p className="text-xs el-muted">{p.credentialHelp}</p>
          <label className="block">
            <span className="el-label">{p.label} read-only key</span>
            <input className="el-input" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} style={{ maxWidth: 420 }} />
          </label>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" className="mt-0.5" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>
              I allow Eloway to read the items listed above from {p.label}. The key is encrypted, never shown again, and I can disconnect at any time.
            </span>
          </label>
          <button className="el-btn" type="submit" disabled={busy || !agree || token.trim().length < 8}>
            {busy ? "Checking key…" : `Connect ${p.label}`}
          </button>
        </form>
      )}

      {p.connected && (
        <div className="space-y-2">
          <p className="text-sm font-bold">In this budget</p>
          {assignments.length === 0 ? (
            <p className="text-sm el-muted">No {p.sourceNoun}s assigned yet. Pick the ones that belong to this budget below.</p>
          ) : (
            <ul className="space-y-1">
              {assignments.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>
                    {a.label} <span className="el-muted text-xs">from {a.since} · last sync {when(a.lastSyncAt)}</span>
                  </span>
                  <button className="el-btn ghost small" onClick={() => void unassign(a)}>
                    Remove from budget
                  </button>
                </li>
              ))}
            </ul>
          )}
          {sources && sources.filter((s) => !assignments.some((a) => a.externalId === s.externalId)).length > 0 && (
            <div className="space-y-2 pt-2">
              <div className="flex flex-wrap items-end gap-2">
                <p className="text-sm font-bold">Available {p.sourceNoun}s</p>
                <label className="text-xs">
                  <span className="el-label">Read activity from</span>
                  <input className="el-input compact" type="date" value={since} onChange={(e) => setSince(e.target.value)} />
                </label>
                <span className="text-xs el-muted">3, 6 or 12 months back is typical.</span>
              </div>
              <ul className="space-y-1">
                {sources
                  .filter((s) => !assignments.some((a) => a.externalId === s.externalId))
                  .map((s) => (
                    <li key={s.externalId} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span>
                        {s.label} {s.detail && <span className="el-muted text-xs">{s.detail}</span>} {s.balance != null && <span className="el-amount text-xs el-muted">{formatMoney(s.balance)}</span>}
                      </span>
                      <button className="el-btn small secondary" onClick={() => void assign(s)}>
                        Add to this budget
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          )}
          <div className="pt-2">
            {!confirmDisconnect ? (
              <button className="el-btn ghost small" onClick={() => setConfirmDisconnect(true)}>
                Disconnect {p.label}
              </button>
            ) : (
              <Notice>
                <p>Disconnecting erases the stored key and stops all future reads from {p.label}, for every budget. Records already brought in stay, so your history and totals don&apos;t change. You can delete them from Transactions.</p>
                <div className="flex gap-2 mt-2">
                  <button className="el-btn small danger" disabled={busy} onClick={() => void disconnect()}>
                    Disconnect
                  </button>
                  <button className="el-btn small ghost" onClick={() => setConfirmDisconnect(false)}>
                    Keep connected
                  </button>
                </div>
              </Notice>
            )}
          </div>
        </div>
      )}
      {p.unverified.length > 0 && (
        <details className="text-xs el-muted">
          <summary className="cursor-pointer">Not yet verified with a live {p.label} account</summary>
          <ul className="list-disc pl-5 mt-1 space-y-1">
            {p.unverified.map((u) => (
              <li key={u}>{u}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
