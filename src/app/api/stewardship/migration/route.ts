import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/api-helpers";
import { readJson, stewardshipError } from "@/lib/stewardship/http";
import { migrateUser, rollbackUser } from "@/lib/stewardship/migrate";

export const dynamic = "force-dynamic";

/** The reconciliation report: a dry run that changes nothing. */
export async function GET() {
  try {
    const userId = await requireAuth();
    return NextResponse.json({ report: await migrateUser(userId, "dry-run") });
  } catch (e) {
    return stewardshipError(e);
  }
}

/** apply: migrate what's pending (blocked if totals don't reconcile). rollback: remove migrated rows the user hasn't edited. */
export async function POST(req: Request) {
  try {
    const userId = await requireAuth();
    const b = await readJson(req);
    const action = z.enum(["apply", "rollback"]).parse(b.action);
    if (action === "rollback") {
      z.literal(true).parse(b.confirm);
      return NextResponse.json({ report: await rollbackUser(userId) });
    }
    return NextResponse.json({ report: await migrateUser(userId, "apply") });
  } catch (e) {
    return stewardshipError(e);
  }
}
