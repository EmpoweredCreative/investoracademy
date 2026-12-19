"use client";

/**
 * Cash Flow: bank cash movement and budget results side by side (they differ on
 * purpose), and a dated cash forecast that starts from the actual balance.
 */
import { useState } from "react";
import { counts, summarizeMonth } from "@/lib/stewardship/plan";
import { formatMoney, parseMinor } from "@/lib/stewardship/money";
import { addMonthsYm, formatDay, formatMonth, monthList } from "@/lib/stewardship/months";
import { forecastCash, shortfallInsight } from "@/lib/stewardship/cashForecast";
import { cashEventsFrom } from "@/lib/stewardship/cashEvents";
import { useBudget } from "@/components/stewardship/BudgetContext";
import { cashStart } from "@/components/stewardship/cash";
import { ErrorBlock, LoadingBlock, Notice } from "@/components/stewardship/ui";

export default function CashFlowPage() {
  const { data, error, reload, patchBudget } = useBudget();
  const [days, setDays] = useState(30);
  const [late, setLate] = useState(0);
  const [bal, setBal] = useState("");
  if (error && !data) return <ErrorBlock message={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock rows={8} />;

  const cur = data.budget.currency;
  const f = (n: number, sign = false) => formatMoney(n, { currency: cur, sign });
  const thisMonth = data.today.slice(0, 7);
  const first = addMonthsYm(thisMonth, -5) < data.budget.startMonth ? data.budget.startMonth : addMonthsYm(thisMonth, -5);
  const months = monthList(first, thisMonth).reverse();
  const start = cashStart(data);
  const events = cashEventsFrom(data.lines, data.transactions, data.invoices, data.today, days);
  const fc = start ? forecastCash({ date: data.today, balance: start.balance }, events, days, { lateReceiptsDays: late || undefined }) : null;
  const insight = start ? shortfallInsight({ date: data.today, balance: start.balance }, events, Math.min(days, 14), cur) : null;

  return (
    <div className="space-y-5">
      <section className="el-card space-y-3">
        <div>
          <h2 className="el-h2">Dated cash forecast</h2>
          <p className="text-sm el-muted">Starts from your actual balance today and applies what&apos;s still expected, on the dates it&apos;s expected. Past activity is already in the balance, so nothing is counted twice.</p>
        </div>
        {!start ? (
          <div className="space-y-2">
            <Notice tone="info">Add your current cash balance (or assign a Mercury account in Connections) to see a dated forecast.</Notice>
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const v = parseMinor(bal);
                if (v != null) void patchBudget({ cashBalance: v, cashBalanceAsOf: data.today });
              }}
            >
              <label className="text-xs">
                <span className="el-label">Cash available today</span>
                <input className="el-input compact el-amount" inputMode="decimal" value={bal} onChange={(e) => setBal(e.target.value)} style={{ width: 160 }} />
              </label>
              <button className="el-btn small" type="submit" disabled={parseMinor(bal) == null}>
                Save balance
              </button>
            </form>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <p className="text-sm">
                Starting balance <span className="el-amount font-bold">{f(start.balance)}</span> <span className="el-muted text-xs">({start.source}, {formatDay(start.asOf.slice(0, 10))})</span>
              </p>
              <label className="text-xs">
                <span className="el-label">Look ahead</span>
                <select className="el-select compact" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                  {[14, 30, 60, 90].map((d) => (
                    <option key={d} value={d}>
                      {d} days
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                <span className="el-label">If expected payments arrive late</span>
                <select className="el-select compact" value={late} onChange={(e) => setLate(Number(e.target.value))}>
                  <option value={0}>On time</option>
                  <option value={7}>1 week late</option>
                  <option value={14}>2 weeks late</option>
                  <option value={30}>30 days late</option>
                </select>
              </label>
            </div>
            {insight && (
              <div className={insight.tone === "attention" ? "el-notice" : "el-info"}>
                <p className="font-bold text-sm">{insight.title}</p>
                <p className="text-sm">{insight.body}</p>
              </div>
            )}
            {fc && (
              <>
                <p className="text-sm">
                  Lowest point: <span className={`el-amount font-bold ${fc.lowest.balance < 0 ? "el-loss" : ""}`}>{f(fc.lowest.balance)}</span> on {formatDay(fc.lowest.date)}. In {f(fc.inflow)} · out {f(fc.outflow)} over {days} days. Expected income is an estimate until it arrives.
                </p>
                <div className="overflow-x-auto">
                  <table className="el-table text-sm">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>What</th>
                        <th className="num">Amount</th>
                        <th className="num">Balance after</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fc.points.flatMap((p) =>
                        p.events.map((e, i) => (
                          <tr key={`${p.date}-${i}`}>
                            <td className="el-num whitespace-nowrap">{i === 0 ? formatDay(p.date) : ""}</td>
                            <td>
                              {e.label} {e.canBeLate && <span className="el-chip">expected</span>}
                            </td>
                            <td className={`num el-amount ${e.amount > 0 ? "el-gain" : ""}`}>{f(e.amount, true)}</td>
                            <td className={`num el-amount ${p.balance < 0 ? "el-loss" : ""}`}>{i === p.events.length - 1 ? f(p.balance) : ""}</td>
                          </tr>
                        ))
                      )}
                      {fc.points.length === 0 && (
                        <tr>
                          <td colSpan={4} className="el-muted">
                            Nothing planned in this window.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </section>

      <section className="el-card space-y-2">
        <h2 className="el-h2">Month by month</h2>
        <p className="text-xs el-muted">
          Bank movement is every posted dollar in and out, including transfers between your own accounts. Budget results count a transfer to savings once, as an allocation, never also as spending. Operating result is {data.budget.kind === "BUSINESS" ? "revenue" : "income"} minus expenses and debt payments. Available to spend is what&apos;s left on spending items this month.
        </p>
        <div className="overflow-x-auto">
          <table className="el-table text-sm">
            <thead>
              <tr>
                <th>Month</th>
                <th className="num">Bank in</th>
                <th className="num">Bank out</th>
                <th className="num">Net bank movement</th>
                <th className="num">{data.budget.kind === "BUSINESS" ? "Revenue" : "Income"}</th>
                <th className="num">Spending</th>
                <th className="num">Allocations</th>
                <th className="num">Operating result</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => {
                const s = summarizeMonth(data.lines, data.transactions, m, data.today);
                const posted = data.transactions.filter((t) => counts(t) && !t.pending && t.date.slice(0, 7) === m);
                const bankIn = posted.filter((t) => t.amount > 0).reduce((a, t) => a + t.amount, 0);
                const bankOut = posted.filter((t) => t.amount < 0).reduce((a, t) => a - t.amount, 0);
                return (
                  <tr key={m}>
                    <td className="whitespace-nowrap">
                      {formatMonth(m, "short")}
                      {m === thisMonth && <span className="el-muted text-xs"> so far</span>}
                    </td>
                    <td className="num el-amount">{f(bankIn)}</td>
                    <td className="num el-amount">{f(bankOut)}</td>
                    <td className="num el-amount">{f(bankIn - bankOut, true)}</td>
                    <td className="num el-amount">{f(s.actual.income)}</td>
                    <td className="num el-amount">{f(s.actual.spending)}</td>
                    <td className="num el-amount">{f(s.actual.allocations)}</td>
                    <td className={`num el-amount ${s.actual.surplusBeforeAllocations < 0 ? "el-loss" : ""}`}>{f(s.actual.surplusBeforeAllocations, true)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
