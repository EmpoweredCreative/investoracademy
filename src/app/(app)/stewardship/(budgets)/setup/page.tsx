"use client";

/** Step 2 and 3: optional sources, then import, reconcile and (optionally) analyze. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { ImportWizard } from "@/components/stewardship/ImportWizard";
import { ConnectionsPanel } from "@/components/stewardship/ConnectionsPanel";
import { HistorySuggest } from "@/components/stewardship/HistorySuggest";
import { EmptyState, ErrorBlock, LoadingBlock } from "@/components/stewardship/ui";

type Source = "manual" | "import" | "mercury" | "tillage" | "statements";

const SOURCES: { id: Source; title: string; body: string; business?: boolean }[] = [
  { id: "manual", title: "Enter it myself", body: "Type amounts into the suggested categories, or start blank. You can add transactions by hand too." },
  { id: "import", title: "Import a spreadsheet", body: "An Excel workbook (.xlsx) or CSV: your current budget, a transaction export, or both." },
  { id: "statements", title: "Bank or card statements", body: "Use the CSV or Excel export your bank offers. It comes in through the spreadsheet import." },
  { id: "mercury", title: "Connect Mercury", body: "Business bank balances and posted or pending transactions, for the accounts you choose." },
  { id: "tillage", title: "Connect Tillage", body: "Invoices for a team you choose: amounts, due dates and what's been paid." },
];

export default function SetupPage() {
  const router = useRouter();
  const { data, loading, error, reload, patchBudget, budgets } = useBudget();
  const [picked, setPicked] = useState<Set<Source>>(new Set(["manual"]));

  if (budgets && budgets.length === 0) return <EmptyState title="No budget yet" action={<Link className="el-btn" href="/stewardship/new">Create Budget</Link>} />;
  if (error) return <ErrorBlock message={error} onRetry={() => void reload()} />;
  if (!data || loading && !data) return <LoadingBlock />;

  const toggle = (s: Source) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(s)) n.delete(s);
      else n.add(s);
      return n;
    });

  const next = async () => {
    await patchBudget({ setupStep: "review" });
    router.push("/stewardship/review");
  };

  return (
    <div className="max-w-4xl space-y-5">
      <div>
        <h2 className="el-h2">Bring your finances together</h2>
        <p className="text-sm el-muted">All optional. Pick any mix now, and add more later from Connections.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {SOURCES.map((s) => (
          <label key={s.id} className="el-card cursor-pointer block" style={picked.has(s.id) ? { borderColor: "var(--el-action)", boxShadow: "0 0 0 1px var(--el-action)" } : undefined}>
            <span className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={picked.has(s.id)} onChange={() => toggle(s.id)} />
              <span>
                <span className="font-bold block">{s.title}</span>
                <span className="text-sm el-muted block">{s.body}</span>
              </span>
            </span>
          </label>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 sticky top-12 z-10 py-2" style={{ background: "var(--el-cream)" }}>
        <button className="el-btn" onClick={() => void next()}>
          Continue to Review &amp; Customize
        </button>
        <button className="el-btn secondary" onClick={() => void next()}>
          Continue without connecting
        </button>
      </div>

      {(picked.has("import") || picked.has("statements")) && (
        <section className="el-card space-y-3">
          <h3 className="el-h2">Import a spreadsheet or statement export</h3>
          {picked.has("statements") && (
            <p className="text-sm el-muted">
              Most banks offer a CSV or Excel download of a statement period; upload that here. Reading PDF statements isn&apos;t available for budgets yet, so nothing is guessed from a PDF. Enter the key amounts by hand instead if there&apos;s no export.
            </p>
          )}
          <ImportWizard />
        </section>
      )}
      {(picked.has("mercury") || picked.has("tillage")) && (
        <section className="space-y-3">
          <ConnectionsPanel only={[...(picked.has("mercury") ? ["mercury" as const] : []), ...(picked.has("tillage") ? ["tillage" as const] : [])]} />
        </section>
      )}
      {data.transactions.length > 0 && (
        <section className="el-card">
          <h3 className="el-h2 mb-2">Analyze (optional)</h3>
          <HistorySuggest />
        </section>
      )}
    </div>
  );
}
