"use client";

/**
 * Debt Payoff: what rolling payments forward (snowball or avalanche) and paying a little
 * extra each month would do to the debts you already have: when you'd be debt-free and
 * how much interest you'd save, compared with paying the minimums. No new loans.
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, Snowflake, TrendingDown } from "lucide-react";
import { CompareChart, CompareLegend } from "@/components/charts/EconCharts";
import { InfoTip } from "@/components/ui/InfoTip";
import { FoundationPage, Notice, Section, Tile } from "@/components/foundation/FoundationPage";
import { addMonths, simulatePayoff, type PayoffDebt, type PayoffResult } from "@/lib/foundation/calc";
import { DEBT_TYPE_OPTIONS, fmtMoney, fmtMonth, labelOf } from "@/lib/foundation/labels";

type Strategy = "snowball" | "avalanche";
const STRATEGIES: { value: Strategy; label: string; icon: typeof Snowflake; blurb: string }[] = [
  { value: "snowball", label: "Snowball", icon: Snowflake, blurb: "Smallest balance first. Each debt you clear frees its payment for the next one, and the quick wins keep you going." },
  { value: "avalanche", label: "Avalanche", icon: TrendingDown, blurb: "Highest interest rate first. Same payments, usually the least interest overall." },
];
const QUICK = [0, 100, 250, 500, 1000];
const LADDER = [0, 100, 250, 500, 1000];

export default function DebtPayoffPage() {
  const [strategy, setStrategy] = useState<Strategy>("snowball");
  const [extraText, setExtraText] = useState("250");
  const [includeMortgage, setIncludeMortgage] = useState(false);
  const extra = Math.max(0, Math.min(1e6, Number(extraText.replace(/[$,]/g, "")) || 0));

  return (
    <FoundationPage title="Debt Payoff" subtitle="What rolling your payments forward and paying a little extra would save you, with the debts you already have.">
      {(data) => {
        const items = data.summary.debt.items;
        const byId = new Map(data.debts.map((d) => [d.id, d]));
        const hasMortgage = items.some((d) => d.type === "MORTGAGE" && d.balance > 0);
        const eligible: PayoffDebt[] = items
          .filter((d) => d.apr != null && d.balance > 0 && (includeMortgage || d.type !== "MORTGAGE"))
          // Principal and interest only: escrow doesn't pay down the balance.
          .map((d) => ({ id: d.id, lender: d.lender, balance: d.balance, apr: d.apr!, payment: byId.get(d.id)?.monthlyPayment ?? d.payment }));
        const missingRate = items.filter((d) => d.apr == null && d.balance > 0);

        if (items.length === 0) {
          return (
            <Notice>
              Your debts come from your budget. Open a loan or card line on the <Link href="/stewardship/budget" className="text-accent underline">Budget</Link> and enter its balance and rate, or pull them from SimpleFIN.
            </Notice>
          );
        }
        return (
          <Planner
            eligible={eligible}
            today={data.today}
            strategy={strategy}
            setStrategy={setStrategy}
            extra={extra}
            extraText={extraText}
            setExtraText={setExtraText}
            hasMortgage={hasMortgage}
            includeMortgage={includeMortgage}
            setIncludeMortgage={setIncludeMortgage}
            missingRate={missingRate.map((d) => `${d.lender} (${labelOf(DEBT_TYPE_OPTIONS, d.type)})`)}
          />
        );
      }}
    </FoundationPage>
  );
}

function Planner(p: {
  eligible: PayoffDebt[];
  today: string;
  strategy: Strategy;
  setStrategy: (s: Strategy) => void;
  extra: number;
  extraText: string;
  setExtraText: (s: string) => void;
  hasMortgage: boolean;
  includeMortgage: boolean;
  setIncludeMortgage: (b: boolean) => void;
  missingRate: string[];
}) {
  const { eligible, today, strategy, extra } = p;
  const key = JSON.stringify(eligible);
  const r = useMemo(() => {
    const run = (x: number, rollover: boolean) => simulatePayoff(eligible, { strategy, extra: x, today, rollover });
    return {
      // Minimums: each debt keeps its own payment; when one is paid off, that payment stops.
      minimums: run(0, false),
      rollOnly: run(0, true),
      extraOnly: run(extra, false),
      plan: run(extra, true),
      ladder: [...new Set([...LADDER, extra])].sort((a, b) => a - b).map((x) => ({ extra: x, result: run(x, true) })),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, strategy, extra, today]);

  const label = STRATEGIES.find((s) => s.value === strategy)!.label;
  const min = r.minimums;
  const total = eligible.reduce((s, d) => s + d.balance, 0);
  const payments = eligible.reduce((s, d) => s + d.payment, 0);
  const saved = (x: PayoffResult) => (min.totalInterest != null && x.totalInterest != null ? min.totalInterest - x.totalInterest : null);
  const sooner = (x: PayoffResult) => (min.months != null && x.months != null ? min.months - x.months : null);
  const horizon = Math.min(360, Math.max(r.plan.months ?? 360, min.months ?? (r.plan.months ?? 336) + 24));
  const cut = (xs: number[]) => xs.slice(0, horizon + 1);
  const minDate = new Map(min.order.map((o) => [o.id, o.date]));

  const rows: { name: string; how: string; x: PayoffResult; highlight?: boolean }[] = [
    { name: "Minimums only", how: `Keep paying ${fmtMoney(payments)}/mo across your debts; when one is paid off, its payment stops.`, x: min },
    { name: `${label}`, how: "Same money each month: when a debt is paid off, its payment rolls onto the next one.", x: r.rollOnly },
    ...(extra > 0
      ? [
          { name: `Extra ${fmtMoney(extra)}/mo`, how: "The extra goes to one debt at a time, but paid-off payments stop.", x: r.extraOnly },
          { name: `${label} + ${fmtMoney(extra)}/mo`, how: "Roll payments forward and add the extra: the fastest of these.", x: r.plan, highlight: true },
        ]
      : []),
  ];

  if (eligible.length === 0) {
    return (
      <Notice>
        None of your debts have an interest rate yet. Open each loan or card line on the <Link href="/stewardship/budget" className="text-accent underline">Budget</Link> and add its APR with &ldquo;Edit debt details&rdquo;.
      </Notice>
    );
  }

  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile label="Debt in this plan" value={fmtMoney(total)} hint={`${eligible.length} debt${eligible.length === 1 ? "" : "s"}`} />
        <Tile label="Monthly payments" value={fmtMoney(payments)} hint="Principal and interest" />
        <Tile label="Debt-free at minimums" value={min.debtFreeDate ? fmtMonth(min.debtFreeDate) : "Never"} />
        <Tile label="Interest at minimums" value={min.totalInterest != null ? fmtMoney(min.totalInterest) : "Keeps growing"} tone="text-danger" />
      </div>

      <Section title="Your plan">
        <div className="flex flex-wrap items-end gap-4">
          <div className="inline-flex rounded-xl border border-border p-1 gap-1" role="radiogroup" aria-label="Payoff order">
            {STRATEGIES.map((s) => (
              <button
                key={s.value}
                type="button"
                role="radio"
                aria-checked={strategy === s.value}
                onClick={() => p.setStrategy(s.value)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${strategy === s.value ? "bg-accent text-on-accent" : "text-muted hover:text-foreground"}`}
              >
                <s.icon className="w-4 h-4" />
                {s.label}
              </button>
            ))}
          </div>
          <label className="block">
            <span className="text-xs text-muted">Extra toward debt each month</span>
            <input
              value={p.extraText}
              onChange={(e) => p.setExtraText(e.target.value)}
              inputMode="decimal"
              className="mt-1 block w-32 px-3 py-1.5 bg-background border border-border rounded-lg text-sm num focus:outline-none focus:ring-2 focus:ring-accent/50"
            />
          </label>
          <div className="flex flex-wrap gap-1.5 pb-1" aria-label="Quick amounts">
            {QUICK.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => p.setExtraText(String(q))}
                className={`rounded-full border px-2.5 py-1 text-xs num ${extra === q ? "border-accent bg-accent/10 text-accent" : "border-border text-muted hover:text-foreground"}`}
              >
                {q === 0 ? "None" : `+${fmtMoney(q)}`}
              </button>
            ))}
          </div>
          {p.hasMortgage && (
            <label className="flex items-center gap-2 text-sm pb-1.5">
              <input type="checkbox" checked={p.includeMortgage} onChange={(e) => p.setIncludeMortgage(e.target.checked)} />
              Include mortgage
            </label>
          )}
        </div>
        <p className="text-xs text-muted">{STRATEGIES.find((s) => s.value === strategy)!.blurb}</p>

        <div className="rounded-2xl border border-border bg-card shadow-card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-[0.12em] text-muted">
                <th className="px-4 py-2.5 font-semibold">Plan</th>
                <th className="px-4 py-2.5 font-semibold">Debt-free</th>
                <th className="px-4 py-2.5 font-semibold text-right">Interest</th>
                <th className="px-4 py-2.5 font-semibold text-right">You save</th>
                <th className="px-4 py-2.5 font-semibold text-right">Sooner by</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((row) => {
                const s = row === rows[0] ? null : saved(row.x);
                const m = row === rows[0] ? null : sooner(row.x);
                return (
                  <tr key={row.name} className={row.highlight ? "bg-success/5" : undefined}>
                    <td className="px-4 py-2.5">
                      <p className="font-medium">{row.name}</p>
                      <p className="text-xs text-muted">{row.how}</p>
                    </td>
                    <td className="px-4 py-2.5 num whitespace-nowrap">{row.x.debtFreeDate ? fmtMonth(row.x.debtFreeDate) : "Never"}</td>
                    <td className="px-4 py-2.5 num text-right whitespace-nowrap">{row.x.totalInterest != null ? fmtMoney(row.x.totalInterest) : "Keeps growing"}</td>
                    <td className={`px-4 py-2.5 num text-right whitespace-nowrap ${s && s > 0 ? "text-success font-semibold" : "text-muted"}`}>{row === rows[0] ? "—" : s != null ? fmtMoney(Math.max(0, s)) : "—"}</td>
                    <td className="px-4 py-2.5 num text-right whitespace-nowrap text-muted">{row === rows[0] ? "—" : m != null ? months(m) : min.months == null && row.x.months != null ? "Paid off vs. never" : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {strategy === "snowball" && r.plan.totalInterest != null && (() => {
          const av = simulatePayoff(eligible, { strategy: "avalanche", extra, today });
          const diff = av.totalInterest != null ? r.plan.totalInterest - av.totalInterest : 0;
          return diff >= 1 ? <p className="text-xs text-muted">Avalanche would cost {fmtMoney(diff)} less in interest with the same payments. Snowball trades that for quicker wins.</p> : null;
        })()}
      </Section>

      <Section title="What each extra amount saves">
        <div className="rounded-2xl border border-border bg-card shadow-card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-[0.12em] text-muted">
                <th className="px-4 py-2.5 font-semibold">{label} plus</th>
                <th className="px-4 py-2.5 font-semibold">Debt-free</th>
                <th className="px-4 py-2.5 font-semibold text-right">Interest</th>
                <th className="px-4 py-2.5 font-semibold text-right">Saved vs. minimums</th>
                <th className="px-4 py-2.5 font-semibold text-right">Sooner by</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {r.ladder.map(({ extra: x, result }) => {
                const s = saved(result);
                const m = sooner(result);
                return (
                  <tr key={x} className={x === extra ? "bg-accent/5" : undefined}>
                    <td className="px-4 py-2 num">{x === 0 ? "Nothing extra" : `${fmtMoney(x)}/mo`}</td>
                    <td className="px-4 py-2 num">{result.debtFreeDate ? fmtMonth(result.debtFreeDate) : "Never"}</td>
                    <td className="px-4 py-2 num text-right">{result.totalInterest != null ? fmtMoney(result.totalInterest) : "Keeps growing"}</td>
                    <td className="px-4 py-2 num text-right text-success">{s != null ? fmtMoney(Math.max(0, s)) : "—"}</td>
                    <td className="px-4 py-2 num text-right text-muted">{m != null ? months(m) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Total debt over time">
        <div className="rounded-2xl border border-border bg-card p-4 shadow-card space-y-2">
          <CompareLegend
            series={[
              { label: "Your plan", color: "var(--series-1)" },
              { label: "Minimums only", color: "var(--series-2)", dash: "6 4" },
            ]}
          />
          <CompareChart
            label="Total debt over time"
            series={[
              { label: "Your plan", values: cut(r.plan.timeline), color: "var(--series-1)" },
              { label: "Minimums only", values: cut(min.timeline), color: "var(--series-2)", dash: "6 4" },
            ]}
            xLabel={(i) => fmtMonth(addMonths(today, i))}
            format={(v) => (Math.abs(v) >= 1000 ? `$${Math.round(v / 1000)}k` : fmtMoney(v))}
          />
        </div>
      </Section>

      <Section title="Payoff order">
        <ol className="rounded-2xl border border-border bg-card divide-y divide-border">
          {r.plan.order.map((o, i) => {
            const next = r.plan.order[i + 1];
            const rolled = next ? next.freedPayment + r.plan.order.slice(0, i + 1).reduce((s, x) => s + x.freedPayment, 0) + extra : 0;
            const was = minDate.get(o.id);
            return (
              <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                <span className="grid place-items-center w-6 h-6 rounded-full bg-accent/10 text-accent text-xs font-semibold">{i + 1}</span>
                <span className="font-medium">{o.lender}</span>
                <span className="text-muted">
                  paid off {o.date ? fmtMonth(o.date) : "—"}
                  {was !== o.date && <span className="text-xs"> (minimums: {was ? fmtMonth(was) : "never"})</span>}
                </span>
                <span className="ml-auto text-xs text-muted num">{fmtMoney(o.interest)} interest</span>
                {next && (
                  <span className="w-full pl-9 text-xs text-muted inline-flex items-center gap-1">
                    <ArrowDown className="w-3 h-3" />
                    then {fmtMoney(rolled)}/mo goes to {next.lender}
                    <InfoTip label={`How ${fmtMoney(rolled)}/mo adds up`} ariaLabel={`How ${fmtMoney(rolled)} a month adds up`}>
                      <Breakdown
                        rows={[
                          [`${next.lender}'s own payment`, next.freedPayment],
                          ...r.plan.order.slice(0, i + 1).map((d): [string, number] => [`Freed from ${d.lender}`, d.freedPayment]),
                          ...(extra > 0 ? [["Your extra each month", extra] as [string, number]] : []),
                        ]}
                        total={rolled}
                      />
                    </InfoTip>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </Section>

      {p.missingRate.length > 0 && (
        <Notice>
          Not included until they have an interest rate: {p.missingRate.join(", ")}. Add it on the debt&apos;s line in your <Link href="/stewardship/budget" className="text-accent underline">Budget</Link> with &ldquo;Edit debt details&rdquo;.
        </Notice>
      )}
    </>
  );
}

/** The sum behind a rolled-over payment: the next debt's own payment, each paid-off debt's payment, and the extra. */
function Breakdown({ rows, total }: { rows: [string, number][]; total: number }) {
  return (
    <span className="block">
      {rows.map(([k, v]) => (
        <span key={k} className="flex justify-between gap-3">
          <span>{k}</span>
          <span className="num text-foreground">{fmtMoney(v, 2)}</span>
        </span>
      ))}
      <span className="mt-1 pt-1 border-t border-border flex justify-between gap-3 font-semibold text-foreground">
        <span>Each month</span>
        <span className="num">{fmtMoney(total, 2)}</span>
      </span>
    </span>
  );
}

function months(n: number) {
  if (n <= 0) return "—";
  const y = Math.floor(n / 12);
  const m = n % 12;
  return [y ? `${y} yr` : "", m ? `${m} mo` : ""].filter(Boolean).join(" ");
}
