"use client";

import { useCallback, useEffect, useState } from "react";
import { budgetAction } from "@/components/stewardship/api";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { ConnectionsPanel } from "@/components/stewardship/ConnectionsPanel";
import { ImportWizard } from "@/components/stewardship/ImportWizard";
import { ErrorBlock, LoadingBlock, Notice } from "@/components/stewardship/ui";

interface ImportRow {
  id: string;
  fileName: string;
  kind: string;
  status: string;
  createdAt: string;
  committedAt: string | null;
}

export default function ConnectionsPage() {
  const { data, error, reload, budgetId } = useBudget();
  const [imports, setImports] = useState<ImportRow[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [showImport, setShowImport] = useState(false);
  const load = useCallback(async () => {
    if (!budgetId) return;
    setImports((await budgetAction<{ imports: ImportRow[] }>(budgetId, "import.list").catch(() => ({ imports: [] }))).imports);
  }, [budgetId]);
  useEffect(() => {
    if (!budgetId) return;
    budgetAction<{ imports: ImportRow[] }>(budgetId, "import.list").then(
      (r) => setImports(r.imports),
      () => setImports([])
    );
  }, [budgetId]);
  if (error && !data) return <ErrorBlock message={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock rows={5} />;

  const rollback = async (id: string) => {
    if (!budgetId) return;
    try {
      const r = await budgetAction<{ removedTransactions: number; keptTransactions: number; keptLines: number }>(budgetId, "import.rollback", { batchId: id });
      setMsg(`Rolled back: removed ${r.removedTransactions} transactions, kept ${r.keptTransactions} you'd annotated and ${r.keptLines} items you'd edited.`);
      await Promise.all([load(), reload()]);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <div className="space-y-5 max-w-4xl">
      <div>
        <h2 className="el-h2">Connected sources</h2>
        <p className="text-sm el-muted">Read-only. Each account or team is added to this budget on purpose; other budgets aren&apos;t affected.</p>
      </div>
      <ConnectionsPanel />

      <section className="el-card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="el-h2">Spreadsheet imports</h2>
          <button className="el-btn secondary small" onClick={() => setShowImport((s) => !s)} aria-expanded={showImport}>
            {showImport ? "Close" : "Import a file"}
          </button>
        </div>
        {showImport && <ImportWizard onDone={() => void load()} />}
        {msg && <Notice tone="info">{msg}</Notice>}
        {imports && imports.length === 0 && <p className="text-sm el-muted">No imports yet.</p>}
        {imports && imports.length > 0 && (
          <ul className="text-sm divide-y" style={{ borderColor: "var(--el-line)" }}>
            {imports.map((i) => (
              <li key={i.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span>
                  {i.fileName}{" "}
                  <span className="el-muted text-xs">
                    {new Date(i.createdAt).toLocaleDateString()} · {i.status === "committed" ? "imported" : i.status === "rolled_back" ? "rolled back" : "not imported"}
                  </span>
                </span>
                {i.status === "committed" && (
                  <button className="el-btn small ghost" onClick={() => void rollback(i.id)}>
                    Roll back
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs el-muted">Rolling back removes what an import added, except transactions you&apos;ve since annotated or reclassified and items you&apos;ve edited.</p>
      </section>
    </div>
  );
}
