import type { LineGroup, Schedule } from "./plan";

export type BudgetKind = "PERSONAL" | "BUSINESS";

export interface StarterLine {
  group: LineGroup;
  name: string;
  category: string;
  schedule?: Schedule;
}

/** Suggested starting categories. Every one can be renamed, reordered, merged or removed. */
export const STARTERS: Record<BudgetKind, StarterLine[]> = {
  PERSONAL: [
    { group: "INCOME", name: "Salary", category: "Salary" },
    { group: "INCOME", name: "Side income", category: "Side income" },
    { group: "EXPENSE", name: "Housing", category: "Housing" },
    { group: "EXPENSE", name: "Utilities", category: "Utilities" },
    { group: "EXPENSE", name: "Groceries", category: "Groceries" },
    { group: "EXPENSE", name: "Transportation", category: "Transportation" },
    { group: "EXPENSE", name: "Insurance", category: "Insurance" },
    { group: "EXPENSE", name: "Giving", category: "Giving" },
    { group: "DEBT_SERVICE", name: "Debt payments", category: "Debt" },
    { group: "ALLOCATION", name: "Emergency savings", category: "Savings" },
    { group: "ALLOCATION", name: "Investing", category: "Investing" },
  ],
  BUSINESS: [
    { group: "INCOME", name: "Recurring revenue", category: "Recurring revenue" },
    { group: "INCOME", name: "Project revenue", category: "Projects" },
    { group: "EXPENSE", name: "Payroll", category: "Payroll" },
    { group: "EXPENSE", name: "Contractors", category: "Contractors" },
    { group: "EXPENSE", name: "Software", category: "Software" },
    { group: "EXPENSE", name: "Marketing", category: "Marketing" },
    { group: "EXPENSE", name: "Taxes", category: "Taxes" },
    { group: "DEBT_SERVICE", name: "Loan payments", category: "Debt" },
    { group: "ALLOCATION", name: "Operating reserve", category: "Reserves" },
    { group: "ALLOCATION", name: "Reinvestment", category: "Reinvestment" },
  ],
};

export const KIND_COPY: Record<BudgetKind, { title: string; body: string }> = {
  PERSONAL: {
    title: "Personal budget",
    body: "Household income, bills, giving, debt and savings, so you can see what's left and where it's going.",
  },
  BUSINESS: {
    title: "Business budget",
    body: "Revenue, payroll, operating costs, invoices due and reserves, with a dated view of cash ahead.",
  },
};

export const GROUP_LABEL: Record<LineGroup, { personal: string; business: string }> = {
  INCOME: { personal: "Income", business: "Revenue" },
  EXPENSE: { personal: "Expenses", business: "Expenses" },
  DEBT_SERVICE: { personal: "Debt payments", business: "Debt service" },
  ALLOCATION: { personal: "Savings & investing", business: "Reserves & reinvestment" },
};

export const groupLabel = (group: LineGroup, kind: BudgetKind) =>
  GROUP_LABEL[group][kind === "BUSINESS" ? "business" : "personal"];

export const SCHEDULE_LABEL: Record<Schedule, string> = {
  WEEKLY: "Weekly",
  BIWEEKLY: "Every 2 weeks",
  SEMIMONTHLY: "Twice a month",
  MONTHLY: "Monthly",
  QUARTERLY: "Quarterly",
  ANNUAL: "Yearly",
  ONE_TIME: "One time",
  CUSTOM: "Every N months",
};

/** "Housing › Rent" when a line sits under a category with a different name, else just the name. */
export function lineLabel(l: { name: string; category?: string | null }) {
  const c = l.category?.trim();
  return c && c.toLowerCase() !== l.name.toLowerCase() ? `${c} › ${l.name}` : l.name;
}

/** Lines sorted for pickers: by category, then name. */
export function sortForPicker<T extends { name: string; category?: string | null }>(lines: T[]): T[] {
  return [...lines].sort((a, b) => lineLabel(a).localeCompare(lineLabel(b)));
}
