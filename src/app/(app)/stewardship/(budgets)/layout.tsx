"use client";

import { Suspense, type ReactNode } from "react";
import { BudgetProvider } from "@/components/stewardship/BudgetContext";
import { StewardshipShell } from "@/components/stewardship/StewardshipShell";

export default function BudgetsLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense>
      <BudgetProvider>
        <StewardshipShell>{children}</StewardshipShell>
      </BudgetProvider>
    </Suspense>
  );
}
