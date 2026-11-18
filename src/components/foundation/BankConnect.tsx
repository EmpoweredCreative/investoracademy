"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Check, ExternalLink, Landmark, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { fmtMoney } from "@/lib/foundation/labels";

interface BankAccountRow {
  id: string;
  institution: string | null;
  name: string;
  balance: number;
  balanceDate: string;
  debtId: string | null;
  ignored: boolean;
}

type Status =
  | { connected: false }
  | {
      connected: true;
      lastSyncedAt: string | null;
      lastError: string | null;
      accounts: BankAccountRow[];
      debts: { id: string; lender: string; type: string }[];
    };

const API = "/api/integrations/simplefin";
const IGNORE = "__ignore__";

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never";

/**
 * Connect banks through SimpleFIN Bridge (read-only). The setup token is claimed
 * server-side; the browser never sees the resulting access key.
 */
export function BankConnect() {
  const [status, setStatus] = useState<Status | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"connect" | "sync" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    fetch(API)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (r.ok) setStatus(body);
        else setError(body.error ?? `Couldn't check the bank connection (${r.status})`);
      })
      .catch(() => setError("Couldn't reach the server to check the bank connection."));
  }, []);

  const call = async (method: string, body?: unknown) => {
    setError(null);
    const res = await fetch(API, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error ?? "Something went wrong");
      return null;
    }
    setStatus(data);
    return data;
  };

  const summarize = (r: { accounts: number; newlyLinked: number; balancesUpdated: number; paymentsAdded: number } | null) =>
    r
      ? `Found ${r.accounts} account${r.accounts === 1 ? "" : "s"}` +
        (r.newlyLinked ? `, linked ${r.newlyLinked} to your debts` : "") +
        `, updated ${r.balancesUpdated} balance${r.balancesUpdated === 1 ? "" : "s"}` +
        (r.paymentsAdded ? `, recorded ${r.paymentsAdded} payment${r.paymentsAdded === 1 ? "" : "s"}` : "") +
        "."
      : null;

  const connect = async () => {
    setBusy("connect");
    setNotice(null);
    const data = await call("PUT", { setupToken: token });
    setBusy(null);
    if (data) {
      setToken("");
      setNotice(summarize(data.result));
    }
  };

  const sync = async () => {
    setBusy("sync");
    setNotice(null);
    const data = await call("POST");
    setBusy(null);
    if (data) setNotice(summarize(data.result));
  };

  const link = (accountId: string, value: string) =>
    call("PATCH", { bankAccountId: accountId, debtId: value && value !== IGNORE ? value : null, ignored: value === IGNORE });

  const disconnect = async () => {
    if (!confirm("Disconnect your banks? Balances stop updating automatically. Payment history already recorded is kept.")) return;
    await call("DELETE");
    setNotice("Disconnected. To fully revoke access, also delete the app connection in SimpleFIN Bridge.");
  };

  if (!status) {
    return error ? (
      <p className="rounded-xl border border-danger/30 bg-danger/5 px-3 py-2.5 text-xs text-danger">{error}</p>
    ) : (
      <div className="h-12 rounded-xl bg-background animate-pulse" />
    );
  }

  if (!status.connected) {
    return (
      <div className="rounded-xl border border-border bg-background p-3 space-y-3">
        <div className="flex items-start gap-3">
          <span className="grid place-items-center w-8 h-8 shrink-0 rounded-lg bg-accent/10 text-accent">
            <Landmark className="w-4 h-4" />
          </span>
          <div className="text-sm space-y-1">
            <p className="font-medium">Connect your banks</p>
            <p className="text-xs text-muted">
              In SimpleFIN Bridge, create an app connection and copy the <b>setup token</b>. Paste it here. It works once, and
              WealthOS swaps it for read-only access that&apos;s stored encrypted.
            </p>
            <a
              href="https://beta-bridge.simplefin.org/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
            >
              Open SimpleFIN Bridge <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (token.trim()) connect();
          }}
        >
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="SimpleFIN setup token"
            autoComplete="off"
            spellCheck={false}
            className="flex-1 min-w-0 px-3 py-2 bg-card border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-accent/40"
            aria-label="SimpleFIN setup token"
          />
          <Button type="submit" size="sm" disabled={busy != null || !token.trim()}>
            {busy === "connect" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {busy === "connect" ? "Connecting…" : "Connect"}
          </Button>
        </form>
        {busy === "connect" && <p className="text-[11px] text-muted">Pulling your accounts from SimpleFIN. This can take up to a minute.</p>}
        {error && <p className="text-xs text-danger">{error}</p>}
        {notice && <p className="text-xs text-muted">{notice}</p>}
      </div>
    );
  }

  const linkedTo = new Map(status.accounts.filter((a) => a.debtId).map((a) => [a.debtId!, a.id]));
  const unlinkedDebts = status.debts.filter((d) => !linkedTo.has(d.id));

  return (
    <div className="rounded-xl border border-border bg-background p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm">
          <span className="grid place-items-center w-6 h-6 rounded-full bg-success/15 text-success">
            <Check className="w-3.5 h-3.5" />
          </span>
          <span>
            Banks connected <span className="text-muted">· last synced {when(status.lastSyncedAt)}</span>
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={sync} disabled={busy != null}>
            <RefreshCw className={`w-3.5 h-3.5 ${busy === "sync" ? "animate-spin" : ""}`} />
            {busy === "sync" ? "Syncing…" : "Sync now"}
          </Button>
          <Button size="sm" variant="ghost" onClick={disconnect} disabled={busy != null}>
            Disconnect
          </Button>
        </div>
      </div>

      {status.lastError && (
        <p className="flex gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>SimpleFIN reported: {status.lastError}</span>
        </p>
      )}

      {status.accounts.length === 0 ? (
        <p className="text-xs text-muted">No accounts yet. Add your banks in SimpleFIN Bridge, then Sync now.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {status.accounts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium truncate">{a.name}</p>
                <p className="text-[11px] text-muted truncate">
                  {a.institution ?? "Bank"} · {fmtMoney(a.balance, 2)} · {new Date(a.balanceDate).toLocaleDateString()}
                </p>
              </div>
              <select
                value={a.debtId ?? (a.ignored ? IGNORE : "")}
                onChange={(e) => link(a.id, e.target.value)}
                aria-label={`Link ${a.name} to a debt`}
                className="max-w-full rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
              >
                <option value="">Not linked</option>
                {status.debts
                  .filter((d) => d.id === a.debtId || !linkedTo.has(d.id))
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      Balance for: {d.lender}
                    </option>
                  ))}
                <option value={IGNORE}>Not a debt</option>
              </select>
            </li>
          ))}
        </ul>
      )}

      {unlinkedDebts.length > 0 && status.accounts.length > 0 && (
        <p className="text-[11px] text-muted">
          Not linked yet: {unlinkedDebts.map((d) => d.lender).join(", ")}. Those balances stay estimated until you pick
          their account above.
        </p>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
      {notice && <p className="text-xs text-muted">{notice}</p>}
      <p className="text-[11px] text-muted">
        Read-only through SimpleFIN Bridge. Linked debts take their balance from the bank and record payments
        automatically; WealthOS refreshes about twice a day while you use it.
      </p>
    </div>
  );
}
