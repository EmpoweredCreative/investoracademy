import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-helpers";
import { stewardshipError, readJson } from "@/lib/stewardship/http";
import {
  createBudget,
  lastBudgetId,
  listBudgets,
} from "@/lib/stewardship/service";
import { ensureMigrated } from "@/lib/stewardship/migrate";

export const dynamic = "force-dynamic";

/** The budget picker: every non-archived budget this user owns, plus the one to open. */
export async function GET() {
  try {
    const userId = await requireAuth();
    // First visit after the cutover: bring Foundation records across (dry run first, blocked on any mismatch).
    const migration = await ensureMigrated(userId).catch(() => null);
    const [budgets, last] = await Promise.all([
      listBudgets(userId),
      lastBudgetId(userId),
    ]);
    return NextResponse.json({
      budgets,
      lastBudgetId: last,
      migration: migration
        ? {
            status: migration.status,
            blockers: migration.blockers,
            exceptions: migration.exceptions.length,
          }
        : null,
    });
  } catch (e) {
    return stewardshipError(e);
  }
}

export async function POST(req: Request) {
  try {
    const userId = await requireAuth();
    const budget = await createBudget(userId, (await readJson(req)) as never);
    return NextResponse.json({ budget }, { status: 201 });
  } catch (e) {
    return stewardshipError(e);
  }
}
