"use client";

/** Insights: specific, calm notes about what needs attention. Nothing here moves money. */
import Link from "next/link";
import type { ReactNode } from "react";
import { summarizeMonth } from "@/lib/stewardship/plan";
import { formatMoney, sum } from "@/lib/stewardship/money";
import { daysInMonth, dayDiff, formatMonth } from "@/lib/stewardship/months";
import { invoiceState } from "@/lib/stewardship/receivables";
import { shortfallInsight } from "@/lib/stewardship/cashForecast";
import { cashEventsFrom } from "@/lib/stewardship/cashEvents";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { cashStart } from "@/components/stewardship/cash";
import { ErrorBlock, LoadingBlock } from "@/components/stewardship/ui";

interface Item {
  tone: "attention" | "calm";
  title: string;
  body: ReactNode;
  link?: { href: string; label: string };
}

export default function InsightsPage() {
  const { data, error, reload } = useBudget();
  if (error && !data) return <ErrorBlock message={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock rows={5} />;
  const cur = data.budget.currency;
  const f = (n: number) => formatMoney(n, { currency: cur });
  const month = data.today.slice(0, 7);
  const s = summarizeMonth(data.lines, data.transactions, month, data.today);
  const daysLeft = daysInMonth(month) - Number(data.today.slice(8, 10));
  const items: Item[] = [];

  const start = cashStart(data);
  if (start) {
    const ins = shortfallInsight({ date: data.today, balance: start.balance }, cashEventsFrom(data.lines, data.transactions, data.invoices, data.today, 14), 14, cur);
    items.push({ tone: ins.tone, title: ins.title, body: ins.body, link: { href: "/stewardship/cash-flow", label: "Review cash flow" } });
    const age = dayDiff(start.asOf.slice(0, 10), data.today);
    if (age > 3) items.push({ tone: "attention", title: "Balance may be out of date", body: `The starting balance is from ${age} days ago. Sync or update it so the forecast stays accurate.`, link: { href: "/stewardship/connections", label: "Sync sources" } });
  } else if (data.budget.kind === "BUSINESS") {
    items.push({ tone: "calm", title: "Add a cash balance for a dated forecast", body: "With today's balance, Eloway can show when cash runs tight over the next weeks.", link: { href: "/stewardship/cash-flow", label: "Add balance" } });
  }

  for (const lm of s.lines) {
    if (lm.group === "INCOME" || lm.group === "ALLOCATION" || lm.planned == null || lm.planned <= 0) continue;
    if (lm.actual > lm.planned) {
      items.push({
        tone: "attention",
        title: `${lm.name} is over plan`,
        body: `${f(lm.actual - lm.planned)} over its ${f(lm.planned)} plan${daysLeft > 0 ? ` with ${daysLeft} days left in ${formatMonth(month)}` : ""}.`,
        link: { href: `/stewardship/transactions?line=${lm.lineId}&month=${month}`, label: "See transactions" },
      });
    }
  }
  if (s.planned.unallocated < 0) {
    items.push({ tone: "attention", title: "This month's plan runs a deficit", body: `Planned spending and allocations are ${f(-s.planned.unallocated)} more than planned ${data.budget.kind === "BUSINESS" ? "revenue" : "income"}. That can be deliberate; make sure reserves cover it.`, link: { href: "/stewardship/budget", label: "Open the budget" } });
  }
  if (s.unclassifiedOut + s.unclassifiedIn > 0) {
    items.push({ tone: "calm", title: "Transactions not assigned yet", body: `${f(s.unclassifiedOut)} out and ${f(s.unclassifiedIn)} in this month aren't assigned to a budget item, so they're not in the totals.`, link: { href: `/stewardship/transactions?line=none&month=${month}`, label: "Classify them" } });
  }
  if (s.unsetLines.length) items.push({ tone: "calm", title: "Some items have no amount", body: `${s.unsetLines.length} budget item${s.unsetLines.length === 1 ? "" : "s"} still need an amount. Totals are incomplete until then.`, link: { href: "/stewardship/budget", label: "Fill them in" } });

  const deposits = data.transactions.map((t) => ({ id: t.id, date: t.date, amount: t.amount, invoiceId: t.invoiceId, pending: t.pending, excluded: t.excluded }));
  const overdue = data.invoices.filter((i) => i.status !== "unreadable").map((i) => ({ i, st: invoiceState(i, deposits, data.today) })).filter((x) => x.st.overdue);
  if (overdue.length) {
    items.push({ tone: "attention", title: `${overdue.length} overdue invoice${overdue.length === 1 ? "" : "s"}`, body: `${f(sum(overdue.map((x) => x.st.outstanding)))} is past due. It stays in the forecast as expected, not certain, cash.`, link: { href: "/stewardship/transactions", label: "Check for payments" } });
  }
  const pendingCount = data.transactions.filter((t) => t.pending).length;
  if (pendingCount) items.push({ tone: "calm", title: `${pendingCount} pending transaction${pendingCount === 1 ? "" : "s"}`, body: "Pending activity isn't counted in actuals until it posts." });
  if (data.openReviewItems) items.push({ tone: "attention", title: "Decisions waiting", body: `${data.openReviewItems} item${data.openReviewItems === 1 ? " is" : "s are"} held out of totals until you choose what they are.`, link: { href: "/stewardship/review#decisions", label: "Review" } });

  return (
    <div className="space-y-3 max-w-3xl">
      {items.length === 0 ? (
        <div className="el-card">
          <p className="el-h2">Nothing needs attention right now</p>
          <p className="text-sm el-muted">Spending is within plan and nothing is overdue.</p>
        </div>
      ) : (
        items.map((it, i) => (
          <div key={i} className={`el-card ${it.tone === "attention" ? "" : ""}`} style={it.tone === "attention" ? { borderLeft: "4px solid var(--el-gold)" } : { borderLeft: "4px solid var(--el-sage)" }}>
            <p className="font-bold">{it.title}</p>
            <p className="text-sm mt-1">{it.body}</p>
            {it.link && (
              <Link className="el-link text-sm" href={it.link.href}>
                {it.link.label}
              </Link>
            )}
          </div>
        ))
      )}
      <p className="text-xs el-muted">Projected income is never guaranteed. Eloway doesn&apos;t move money or start payments.</p>
    </div>
  );
}
