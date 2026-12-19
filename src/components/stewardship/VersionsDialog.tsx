"use client";

import { useEffect, useState } from "react";
import { budgetAction } from "./api";
import { useBudget } from "./BudgetContext";
import { Dialog, Notice } from "./ui";

interface Version {
  id: string;
  number: number;
  reason: string;
  createdAt: string;
}

const REASON: Record<string, string> = {
  created: "Created",
  saved: "Saved draft",
  checkpoint: "Autosave checkpoint",
  restored: "Restored",
  activated: "Activated",
  "before-restore": "Before a restore",
  "before-proposal": "Before Foresight changes",
  "proposal-applied": "Foresight changes applied",
  "before-merge": "Before a merge",
};

export function VersionsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { budgetId, run } = useBudget();
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Version | null>(null);

  useEffect(() => {
    if (!open || !budgetId) return;
    budgetAction<{ versions: Version[] }>(budgetId, "version.list")
      .then((r) => setVersions(r.versions))
      .catch((e) => setError(e.message));
  }, [open, budgetId]);

  const restore = async (v: Version) => {
    const r = await run("version.restore", { versionId: v.id }, { revision: true });
    if (r) {
      setConfirm(null);
      onClose();
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Version history">
      {error && <Notice tone="error">{error}</Notice>}
      {!versions && !error && <p className="text-sm el-muted">Loading…</p>}
      {confirm && (
        <Notice className="mb-3">
          <p>Restore version {confirm.number}? Your current plan is saved as a version first, so you can come back to it. Transactions aren&apos;t affected.</p>
          <div className="flex gap-2 mt-2">
            <button className="el-btn small" onClick={() => void restore(confirm)}>
              Restore
            </button>
            <button className="el-btn small ghost" onClick={() => setConfirm(null)}>
              Cancel
            </button>
          </div>
        </Notice>
      )}
      <ul className="divide-y text-sm" style={{ borderColor: "var(--el-line)" }}>
        {versions?.map((v, i) => (
          <li key={v.id} className="py-2 flex items-center justify-between gap-2">
            <span>
              <b>Version {v.number}</b> · {REASON[v.reason] ?? v.reason}
              <span className="block text-xs el-muted">{new Date(v.createdAt).toLocaleString()}</span>
            </span>
            {i > 0 && (
              <button className="el-btn small secondary" onClick={() => setConfirm(v)}>
                Restore
              </button>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
