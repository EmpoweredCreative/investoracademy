"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Plus, Undo2 } from "lucide-react";
import { useBudget } from "./BudgetContext";
import { SaveStatus } from "./ui";

export const VIEWS = [
  { href: "/stewardship", label: "Overview" },
  { href: "/stewardship/budget", label: "Budget" },
  { href: "/stewardship/transactions", label: "Transactions" },
  { href: "/stewardship/cash-flow", label: "Cash Flow" },
  { href: "/stewardship/forecast", label: "Forecast" },
  { href: "/stewardship/insights", label: "Insights" },
  { href: "/stewardship/connections", label: "Connections" },
  { href: "/stewardship/settings", label: "Settings" },
];
const PRIMARY = 4;

export function StewardshipShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { budgets, budgetId, select, data, save, undo, undoLabel, conflict, reload, migration } = useBudget();
  const creating = pathname === "/stewardship/new";
  const current = budgets?.find((b) => b.id === budgetId);

  return (
    <div className="el min-h-[calc(100vh-40px)] -m-4 sm:-m-6 lg:-m-8 p-4 sm:p-6 lg:p-8">
      <div className="max-w-[1240px] mx-auto">
        <header className="flex flex-wrap items-end justify-between gap-3 mb-3">
          <div>
            <p className="text-xs el-muted font-bold uppercase tracking-wider">Stewardship</p>
            <h1 className="el-h1">{creating ? "Create a budget" : "Budgets"}</h1>
          </div>
          {!creating && (
            <div className="flex flex-wrap items-center gap-2">
              {budgets && budgets.length > 0 && (
                <label className="flex items-center gap-2">
                  <span className="text-sm font-bold">Budget</span>
                  <select className="el-select compact" style={{ width: "auto", maxWidth: 320 }} value={budgetId ?? ""} onChange={(e) => select(e.target.value)}>
                    {budgets.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} · {b.kind === "BUSINESS" ? "Business" : "Personal"} · {b.status === "ACTIVE" ? "Active" : "Draft"}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <Link href="/stewardship/new" className="el-btn">
                <Plus size={16} aria-hidden /> Create Budget
              </Link>
            </div>
          )}
        </header>

        {!creating && current && (
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <nav aria-label="Budget views" className="flex-1 min-w-0">
              <Tabs pathname={pathname} />
            </nav>
            <div className="flex items-center gap-3 pl-2">
              <SaveStatus save={save} />
              {undoLabel && (
                <button className="el-btn ghost small" onClick={() => void undo()} title={`Undo: ${undoLabel}`}>
                  <Undo2 size={14} aria-hidden /> Undo
                </button>
              )}
            </div>
          </div>
        )}

        {conflict && (
          <div className="el-notice text-sm my-3 flex flex-wrap items-center justify-between gap-2" role="alert">
            <span>This budget changed in another tab or window. Your last edit wasn&apos;t saved so the newer version isn&apos;t overwritten.</span>
            <button className="el-btn small secondary" onClick={() => void reload()}>
              Load the latest version
            </button>
          </div>
        )}
        {migration?.status === "blocked" && (
          <div className="el-notice text-sm my-3" role="status">
            Some Foundation records couldn&apos;t be brought across because totals didn&apos;t reconcile. Nothing was changed.{" "}
            <Link className="el-link" href="/stewardship/settings#migration">
              See the migration report
            </Link>
          </div>
        )}
        {data && data.openReviewItems > 0 && !pathname.startsWith("/stewardship/review") && (
          <div className="el-info text-sm my-3 flex flex-wrap items-center justify-between gap-2">
            <span>
              {data.openReviewItems} item{data.openReviewItems === 1 ? "" : "s"} need{data.openReviewItems === 1 ? "s" : ""} your decision. They&apos;re left out of totals until you choose.
            </span>
            <Link className="el-btn small secondary" href="/stewardship/review#decisions">
              Review
            </Link>
          </div>
        )}
        <div className="mt-4">{children}</div>
      </div>
    </div>
  );
}

function Tabs({ pathname }: { pathname: string }) {
  const [more, setMore] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setMore(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [more]);
  const isActive = (href: string) => (href === "/stewardship" ? pathname === href : pathname === href || pathname.startsWith(href + "/")) || (href === "/stewardship/budget" && pathname.startsWith("/stewardship/review"));
  return (
    <div className="el-tabs">
      {VIEWS.map((v, i) => (
        <Link key={v.href} href={v.href} className={`el-tab ${i >= PRIMARY ? "hidden md:block" : ""}`} aria-current={isActive(v.href) ? "page" : undefined}>
          {v.label}
        </Link>
      ))}
      <div className="relative md:hidden" ref={ref}>
        <button
          className="el-tab"
          aria-expanded={more}
          aria-haspopup="menu"
          aria-current={VIEWS.slice(PRIMARY).some((v) => isActive(v.href)) ? "page" : undefined}
          onClick={() => setMore((m) => !m)}
          onKeyDown={(e) => e.key === "Escape" && setMore(false)}
        >
          More
        </button>
        {more && (
          <div className="el-menu right-0 top-full" role="menu">
            {VIEWS.slice(PRIMARY).map((v) => (
              <Link key={v.href} href={v.href} role="menuitem" onClick={() => setMore(false)}>
                {v.label}
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
