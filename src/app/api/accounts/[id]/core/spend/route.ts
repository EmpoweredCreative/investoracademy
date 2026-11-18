import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { payForLot, SpendError, takeAsCash, undoSpend } from "@/lib/core/service";
import { coreSpendSchema } from "@/lib/validations";

type Ctx = { params: Promise<{ id: string }> };

async function ownAccount(ctx: Ctx) {
  const userId = await requireAuth();
  const { id: accountId } = await ctx.params;
  const account = await prisma.account.findFirst({ where: { id: accountId, userId }, select: { id: true } });
  return account?.id ?? null;
}

const fail = (error: unknown) =>
  error instanceof SpendError ? NextResponse.json({ error: error.message }, { status: 400 }) : handleApiError(error);

/**
 * POST /api/accounts/:id/core/spend
 *   { action: "PAY_FOR_LOT", lotId, amount?, split? }  premium paid for a synced buy
 *   { action: "TAKE_AS_CASH", underlyingId, amount }    premium taken out as cash
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const accountId = await ownAccount(ctx);
    if (!accountId) return NextResponse.json({ error: "Account not found" }, { status: 404 });
    const input = coreSpendSchema.parse(await req.json());
    const result = await prisma.$transaction(
      async (tx): Promise<object> =>
        input.action === "PAY_FOR_LOT"
          ? payForLot(tx, accountId, { lotId: input.lotId, amount: input.amount, split: input.split })
          : takeAsCash(tx, accountId, input.underlyingId, input.amount),
      { timeout: 30_000 }
    );
    return NextResponse.json(result);
  } catch (error) {
    return fail(error);
  }
}

/** DELETE /api/accounts/:id/core/spend?entryId= — undo a "paid with premium" tag or a cash-out. */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const accountId = await ownAccount(ctx);
    if (!accountId) return NextResponse.json({ error: "Account not found" }, { status: 404 });
    const entryId = req.nextUrl.searchParams.get("entryId");
    if (!entryId) return NextResponse.json({ error: "entryId is required" }, { status: 400 });
    await prisma.$transaction((tx) => undoSpend(tx, accountId, entryId));
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}
