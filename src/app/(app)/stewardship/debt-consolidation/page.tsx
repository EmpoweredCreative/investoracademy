import { redirect } from "next/navigation";

/** Debt Consolidation became Debt Payoff: snowball, avalanche and extra payments on the debts you have. */
export default function DebtConsolidationMoved() {
  redirect("/stewardship/debt-payoff");
}
