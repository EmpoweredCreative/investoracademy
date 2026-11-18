import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { saveCoreSettings, SpendError } from "@/lib/core/service";
import { coreSettingsSchema } from "@/lib/validations";

/**
 * PUT /api/accounts/:id/core/:underlyingId/settings
 * Core on/off, building or exiting, share goal (shares or % of the account), and the count-from date.
 */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string; underlyingId: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId, underlyingId } = await params;
    const account = await prisma.account.findFirst({ where: { id: accountId, userId }, select: { id: true } });
    if (!account) return NextResponse.json({ error: "Account not found" }, { status: 404 });
    const input = coreSettingsSchema.parse(await req.json());
    await prisma.$transaction((tx) => saveCoreSettings(tx, accountId, underlyingId, input), { timeout: 30_000 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof SpendError) return NextResponse.json({ error: error.message }, { status: 400 });
    return handleApiError(error);
  }
}
