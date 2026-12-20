/**
 * Expected cash events from the plan and open invoices, on real dates, for a dated cash
 * forecast. The starting balance already contains everything that has happened, so:
 *  - in the current month only what's still expected (planned − actual so far) is added;
 *  - an invoice contributes only its outstanding balance, and replaces the planned
 *    revenue occurrence it supersedes rather than adding to it;
 *  - amounts expected earlier this month but not yet seen are shown as "not yet seen"
 *    on the next day, never as guaranteed.
 */
import type { CashEvent } from "./cashForecast";
import type { Minor } from "./money";
import { addDays, monthList, ymOf, type Ymd } from "./months";
import { actualFor, occurrences, plannedFor, type LineGroup, type PlanLine, type Txn } from "./plan";
import { invoiceState, type Deposit, type Invoice } from "./receivables";

const KIND: Record<LineGroup, CashEvent["kind"]> = { INCOME: "income", EXPENSE: "expense", DEBT_SERVICE: "debt", ALLOCATION: "allocation" };

export interface InvoiceLike extends Invoice {
  lineId?: string | null;
}

export function cashEventsFrom(lines: PlanLine[], txns: Txn[], invoices: InvoiceLike[], asOf: Ymd, days: number): CashEvent[] {
  const end = addDays(asOf, days);
  const thisMonth = ymOf(asOf);
  const events: CashEvent[] = [];

  // Invoice totals that replace a line's planned amount in a month.
  const superseded = new Map<string, Minor>();
  for (const inv of invoices) {
    if (inv.lineId && inv.supersedes && inv.status !== "void" && inv.status !== "unreadable") {
      const k = `${inv.lineId}|${inv.supersedes}`;
      superseded.set(k, (superseded.get(k) ?? 0) + inv.total);
    }
  }

  for (const ym of monthList(thisMonth, ymOf(end))) {
    for (const line of lines) {
      // Paid from savings: the fund covers it, so it isn't a draw on the cash being forecast.
      if (!line.included || line.fromSavings) continue;
      const dates = occurrences(line, ym);
      if (!dates.length) continue;
      const planned = plannedFor(line, ym);
      if (planned == null || planned === 0) continue;
      const sign = line.group === "INCOME" ? 1 : -1;
      let remaining = planned - (superseded.get(`${line.id}|${ym}`) ?? 0);
      if (ym === thisMonth) remaining -= actualFor(line, ym, txns);
      if (remaining <= 0) continue;

      const future = dates.filter((d) => d > asOf && d <= end);
      const pastDue = ym === thisMonth ? dates.filter((d) => d <= asOf) : [];
      // Spread what's left over the dates still ahead; anything left with no date ahead is "not yet seen".
      const perDate = Math.floor(planned / dates.length);
      let left = remaining;
      const ahead = future.map((d, i) => {
        const amt = i === future.length - 1 && pastDue.length === 0 ? left : Math.min(left, perDate);
        left -= amt;
        return { d, amt };
      });
      for (const { d, amt } of ahead) {
        if (amt > 0) events.push({ date: d, amount: sign * amt, label: line.name, kind: KIND[line.group], canBeLate: line.group === "INCOME" });
      }
      if (left > 0 && pastDue.length) {
        const d = addDays(asOf, 1);
        if (d <= end) events.push({ date: d, amount: sign * left, label: `${line.name} (expected, not yet seen)`, kind: KIND[line.group], canBeLate: line.group === "INCOME" });
      }
    }
  }

  const deposits: Deposit[] = txns.map((t) => ({ id: t.id, date: t.date, amount: t.amount, invoiceId: (t as Txn & { invoiceId?: string | null }).invoiceId ?? null, pending: t.pending, excluded: t.excluded }));
  for (const inv of invoices) {
    if (inv.status === "unreadable") continue;
    const st = invoiceState(inv, deposits, asOf);
    if (st.outstanding <= 0) continue;
    const due = inv.dueOn && inv.dueOn > asOf ? inv.dueOn : addDays(asOf, 1);
    if (due > end) continue;
    events.push({
      date: due,
      amount: st.outstanding,
      label: `Invoice ${inv.number ?? ""}${inv.customer ? ` · ${inv.customer}` : ""}${st.overdue ? " (overdue)" : ""}`.replace("  ", " "),
      kind: "receivable",
      canBeLate: true,
    });
  }
  return events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
