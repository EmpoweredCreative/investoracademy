import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { SimplefinError } from "@/lib/simplefin/client";
import { connectSimplefin, disconnectSimplefin, linkAccount, simplefinStatus, syncSimplefin } from "@/lib/simplefin/sync";

export const maxDuration = 120;

const fail = (error: unknown) =>
  error instanceof SimplefinError ? NextResponse.json({ error: error.message }, { status: 400 }) : handleApiError(error);

/** GET — connection status, bank accounts and their links. Never returns the access URL. */
export async function GET() {
  try {
    const userId = await requireAuth();
    return NextResponse.json(await simplefinStatus(userId));
  } catch (error) {
    return fail(error);
  }
}

const putSchema = z.object({ setupToken: z.string().min(1).max(4000) });

/** PUT { setupToken } — claim the one-time token, store access encrypted, run the first sync. */
export async function PUT(req: NextRequest) {
  try {
    const userId = await requireAuth();
    const { setupToken } = putSchema.parse(await req.json());
    const result = await connectSimplefin(userId, setupToken);
    return NextResponse.json({ ...(await simplefinStatus(userId)), result });
  } catch (error) {
    return fail(error);
  }
}

/** POST — sync now. */
export async function POST() {
  try {
    const userId = await requireAuth();
    const result = await syncSimplefin(userId).catch((e) => {
      if (e instanceof SimplefinError) return null; // saved as lastError, shown in status
      throw e;
    });
    return NextResponse.json({ ...(await simplefinStatus(userId)), result });
  } catch (error) {
    return fail(error);
  }
}

const patchSchema = z.object({
  bankAccountId: z.string().min(1),
  debtId: z.string().min(1).nullable(),
  ignored: z.boolean().optional(),
});

/** PATCH { bankAccountId, debtId | null, ignored? } — link an account to a debt, or unlink it. */
export async function PATCH(req: NextRequest) {
  try {
    const userId = await requireAuth();
    const { bankAccountId, debtId, ignored } = patchSchema.parse(await req.json());
    await linkAccount(userId, bankAccountId, debtId, ignored ?? false);
    return NextResponse.json(await simplefinStatus(userId));
  } catch (error) {
    return fail(error);
  }
}

/** DELETE — forget the stored access and linked accounts (payment history is kept). */
export async function DELETE() {
  try {
    const userId = await requireAuth();
    await disconnectSimplefin(userId);
    return NextResponse.json({ connected: false });
  } catch (error) {
    return fail(error);
  }
}
