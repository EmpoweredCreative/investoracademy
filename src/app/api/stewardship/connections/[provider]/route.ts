import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/api-helpers";
import { stewardshipError } from "@/lib/stewardship/http";
import { providerSources } from "@/lib/stewardship/connections";

export const dynamic = "force-dynamic";

/** The accounts (Mercury) or team (Tillage) this token can read, to assign to a budget. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ provider: string }> },
) {
  try {
    const userId = await requireAuth();
    const p = z.enum(["mercury", "tillage"]).parse((await params).provider);
    return NextResponse.json({ sources: await providerSources(userId, p) });
  } catch (e) {
    return stewardshipError(e);
  }
}
