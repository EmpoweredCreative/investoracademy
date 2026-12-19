import type { LoadedBudget } from "@/lib/stewardship/service";

/** Where a cash forecast starts: assigned bank balances if any, else the balance entered in Settings. */
export function cashStart(data: LoadedBudget): { balance: number; source: string; asOf: string } | null {
  if (data.bankBalances.length) {
    const latest = data.bankBalances.map((b) => b.asOf ?? "").sort().pop() || null;
    return {
      balance: data.bankBalances.reduce((s, b) => s + b.balance, 0),
      source: data.bankBalances.map((b) => b.label).join(", "),
      asOf: latest ? latest.slice(0, 10) : data.today,
    };
  }
  if (data.budget.cashBalance != null) return { balance: data.budget.cashBalance, source: "Entered in Settings", asOf: data.budget.cashBalanceAsOf ?? data.today };
  return null;
}
