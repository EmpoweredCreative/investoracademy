"use client";

/** Overview: where this budget stands this month, and what needs attention. */
import Link from "next/link";
import { actualFor, summarizeMonth } from "@/lib/stewardship/plan";
import { formatMoney, sum } from "@/lib/stewardship/money";
import { addMonthsYm, formatDay, formatMonth, monthList } from "@/lib/stewardship/months";
import { invoiceState } from "@/lib/stewardship/receivables";
import { cashEventsFrom } from "@/lib/stewardship/cashEvents";
import { shortfallInsight } from "@/lib/stewardship/cashForecast";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { cashStart } from "@/components/stewardship/cash";
import { EmptyState, ErrorBlock, LoadingBlock, Notice, Stat } from "@/components/stewardship/ui";

const INVEST_INCOME = /invest|dividend|interest|rental|distribution|royalt/i;

export default function Overview() {
  const { data, error, reload, budgets, budgetsError } = useBudget();

  if (budgetsError) return <ErrorBlock message={budgetsError} onRetry={() => location.reload()} />;
  if (budgets && budgets.length === 0)
    return (
      <EmptyState
        title="Create your first budget"
        body="A personal or business budget takes a few minutes. No uploads, bank connections or AI needed. You can add those later."
        action={
          <Link className="el-btn" href="/stewardship/new">
            Create Budget
          </Link>
        }
      />
    );
  if (error && !data) return <ErrorBlock message={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock rows={6} />;

  const b = data.budget;
  if (b.status === "DRAFT") {
    const next = b.setupStep === "sources" || b.setupStep === "type" ? { href: "/stewardship/setup", label: "Continue: bring your finances together" } : { href: "/stewardship/review", label: "Continue to Review & Customize" };
    return (
      <div className="el-card space-y-2 max-w-2xl">
        <p className="el-chip gold">Draft</p>
        <h2 className="el-h2">Finish setting up {b.name}</h2>
        <p className="text-sm el-muted">Your progress is saved. Pick up where you left off, or skip straight to reviewing the plan.</p>
        <div className="flex flex-wrap gap-2">
          <Link className="el-btn" href={next.href}>
            {next.label}
          </Link>
          {next.href !== "/stewardship/review" && (
            <Link className="el-btn secondary" href="/stewardship/review">
              Skip to Review &amp; Customize
            </Link>
          )}
        </div>
      </div>
    );
  }

  const month = data.today.slice(0, 7);
  const s = summarizeMonth(data.lines, data.transactions, month, data.today);
  const cur = b.currency;
  const f = (n: number) => formatMoney(n, { currency: cur });
  const biz = b.kind === "BUSINESS";
  const upcoming = cashEventsFrom(data.lines, data.transactions, data.invoices, data.today, 14).filter((e) => e.amount < 0);
  const start = cashStart(data);

  return (
    <div className="space-y-5">
      <p className="text-sm el-muted">
        {formatMonth(month)} · as of {formatDay(data.today)}
      </p>
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <Stat label={biz ? "Revenue received" : "Income received"} value={f(s.actual.income)} hint={`of ${f(s.planned.income)} planned`} />
        <Stat label="Spent" value={f(s.actual.spending)} hint={`of ${f(s.planned.spending)} planned · ${f(s.spendingLeft)} left`} />
        <Stat label={biz ? "Set aside (reserves)" : "Saved & invested"} value={f(s.actual.allocations)} hint={`of ${f(s.planned.allocations)} planned`} />
        <Stat label="Forecast unallocated" value={f(s.forecast.unallocated)} tone={s.forecast.unallocated < 0 ? "loss" : undefined} hint="Income − spending − allocations, by month end" />
      </div>
      {s.unsetLines.length > 0 && <Notice>{s.unsetLines.length} budget item{s.unsetLines.length === 1 ? " has" : "s have"} no amount, so planned totals are incomplete.</Notice>}

      <div className="grid gap-4 lg:grid-cols-2">
        {biz ? businessFocus() : personalFocus()}
        <section className="el-card space-y-2">
          <h2 className="el-h2">Due in the next 14 days</h2>
          {upcoming.length === 0 ? (
            <p className="text-sm el-muted">Nothing planned.</p>
          ) : (
            <ul className="text-sm divide-y" style={{ borderColor: "var(--el-line)" }}>
              {upcoming.slice(0, 8).map((e, i) => (
                <li key={i} className="py-1.5 flex justify-between gap-3">
                  <span>
                    <span className="el-muted el-num">{formatDay(e.date)}</span> · {e.label}
                  </span>
                  <span className="el-amount">{f(-e.amount)}</span>
                </li>
              ))}
            </ul>
          )}
          {start && (
            <p className="text-xs el-muted">
              Cash on hand: <span className="el-amount">{f(start.balance)}</span> ({start.source}).{" "}
              <Link className="el-link" href="/stewardship/cash-flow">
                Review cash flow
              </Link>
            </p>
          )}
        </section>
      </div>
    </div>
  );

  function personalFocus() {
    const debtLines = data!.lines.filter((l) => l.group === "DEBT_SERVICE" && l.included);
    const debtPlanned = sum(s.lines.filter((l) => l.group === "DEBT_SERVICE").map((l) => l.planned));
    const debtPaid = sum(s.lines.filter((l) => l.group === "DEBT_SERVICE").map((l) => l.actual));
    const emergency = data!.lines.filter((l) => l.group === "ALLOCATION" && /emergency/i.test(`${l.name} ${l.category ?? ""}`));
    const saved = sum(emergency.flatMap((l) => monthList(b.startMonth, month).map((m) => actualFor(l, m, data!.transactions))));
    const target = sum(emergency.map((l) => l.target));
    const from = addMonthsYm(month, -12);
    const to = addMonthsYm(month, -1);
    const months = monthList(from < b.startMonth ? b.startMonth : from, to);
    const investIncome = sum(data!.lines.filter((l) => l.group === "INCOME" && INVEST_INCOME.test(`${l.name} ${l.category ?? ""}`)).flatMap((l) => months.map((m) => actualFor(l, m, data!.transactions))));
    const expenses = sum(data!.lines.filter((l) => l.group === "EXPENSE" || l.group === "DEBT_SERVICE").flatMap((l) => months.map((m) => actualFor(l, m, data!.transactions))));
    return (
      <section className="el-card space-y-4">
        <div>
          <h2 className="el-h2">Debt payoff</h2>
          {debtLines.length === 0 ? (
            <p className="text-sm el-muted">No debt payments in this budget.</p>
          ) : (
            <p className="text-sm">
              <span className="el-amount">{f(debtPaid)}</span> paid of <span className="el-amount">{f(debtPlanned)}</span> planned this month.{" "}
              <Link className="el-link" href="/stewardship/debt">
                See balances and payoff
              </Link>
            </p>
          )}
        </div>
        <div>
          <h2 className="el-h2">Emergency savings</h2>
          {emergency.length === 0 ? (
            <p className="text-sm el-muted">Add a savings item named &ldquo;Emergency savings&rdquo; to track it here.</p>
          ) : (
            <>
              <p className="text-sm">
                <span className="el-amount">{f(saved)}</span> saved since {formatMonth(b.startMonth)}
                {target > 0 ? (
                  <>
                    {" "}
                    toward a <span className="el-amount">{f(target)}</span> target ({Math.round((saved / target) * 100)}%)
                  </>
                ) : (
                  ". Set a target on the line to see progress."
                )}
              </p>
              {target > 0 && (
                <div className="el-bar mt-1" role="img" aria-label={`${Math.round((saved / target) * 100)} percent of target`}>
                  <span style={{ width: `${Math.min(100, Math.max(0, (saved / target) * 100))}%` }} />
                </div>
              )}
            </>
          )}
        </div>
        <div>
          <h2 className="el-h2">Expenses covered by investment income</h2>
          {months.length === 0 ? (
            <p className="text-sm el-muted">Available after your first full month.</p>
          ) : expenses <= 0 ? (
            <p className="text-sm el-muted">No expenses recorded from {formatMonth(months[0], "short")} to {formatMonth(months[months.length - 1], "short")} yet, so there&apos;s nothing to compare.</p>
          ) : (
            <p className="text-sm">
              <b className="el-num">{Math.round((investIncome / expenses) * 100)}%</b> · investment income <span className="el-amount">{f(investIncome)}</span> ÷ expenses and debt payments <span className="el-amount">{f(expenses)}</span>, {formatMonth(months[0], "short")} to {formatMonth(months[months.length - 1], "short")}. Counts income items named for dividends, interest, rent or investments.
            </p>
          )}
        </div>
      </section>
    );
  }

  function businessFocus() {
    const deposits = data!.transactions.map((t) => ({ id: t.id, date: t.date, amount: t.amount, invoiceId: t.invoiceId, pending: t.pending, excluded: t.excluded }));
    const states = data!.invoices.filter((i) => i.status !== "unreadable").map((i) => ({ inv: i, st: invoiceState(i, deposits, data!.today) }));
    const outstanding = sum(states.map((x) => x.st.outstanding));
    const overdue = states.filter((x) => x.st.overdue);
    const unreadable = data!.invoices.filter((i) => i.status === "unreadable").length;
    const payroll = data!.lines.filter((l) => /payroll|salar|wages/i.test(`${l.name} ${l.category ?? ""}`));
    const nextPayroll = cashEventsFrom(payroll, data!.transactions, [], data!.today, 45)[0];
    const operating = s.actual.income - s.actual.spending;
    const insight = start ? shortfallInsight({ date: data!.today, balance: start.balance }, cashEventsFrom(data!.lines, data!.transactions, data!.invoices, data!.today, 14), 14, cur) : null;
    return (
      <section className="el-card space-y-4">
        {insight && (
          <div className={insight.tone === "attention" ? "el-notice" : "el-info"}>
            <p className="font-bold text-sm">{insight.title}</p>
            <p className="text-sm">{insight.body}</p>
            <Link className="el-link text-sm" href="/stewardship/cash-flow">
              Review cash flow
            </Link>
          </div>
        )}
        <div>
          <h2 className="el-h2">Operating cash flow this month</h2>
          <p className="text-sm">
            <span className={`el-amount ${operating < 0 ? "el-loss" : ""}`}>{formatMoney(operating, { currency: cur, sign: true })}</span> · revenue received minus expenses and debt service paid so far.
          </p>
        </div>
        <div>
          <h2 className="el-h2">Invoices due</h2>
          {data!.invoices.length === 0 ? (
            <p className="text-sm el-muted">
              No invoices. <Link className="el-link" href="/stewardship/connections">Connect Tillage</Link> to see them here.
            </p>
          ) : (
            <p className="text-sm">
              <span className="el-amount">{f(outstanding)}</span> outstanding{overdue.length ? `, ${overdue.length} overdue (not counted as certain cash)` : ""}.
              {unreadable ? ` ${unreadable} invoice${unreadable === 1 ? "" : "s"} couldn't be read and aren't counted.` : ""}
            </p>
          )}
        </div>
        <div>
          <h2 className="el-h2">Reserves</h2>
          <p className="text-sm">
            <span className="el-amount">{f(s.actual.allocations)}</span> set aside this month of <span className="el-amount">{f(s.planned.allocations)}</span> planned.
          </p>
        </div>
        <div>
          <h2 className="el-h2">Upcoming payroll</h2>
          {nextPayroll ? (
            <p className="text-sm">
              <span className="el-amount">{f(-nextPayroll.amount)}</span> on {formatDay(nextPayroll.date)} ({nextPayroll.label}).
            </p>
          ) : (
            <p className="text-sm el-muted">{payroll.length ? "Nothing scheduled in the next 45 days." : "No payroll item in this budget."}</p>
          )}
        </div>
      </section>
    );
  }
}
