import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { getCoreSummary } from "@/lib/core/summary";
import { markCore } from "@/lib/core/service";
import { coreAddSchema } from "@/lib/validations";

async function ownAccount(accountId: string, userId: string) {
  return prisma.account.findFirst({ where: { id: accountId, userId }, select: { id: true } });
}

/**
 * GET /api/accounts/:id/core
 * Core stocks with their wheel income, goals, cost per share and premium to spend.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    if (!(await ownAccount(accountId, userId))) return NextResponse.json({ error: "Account not found" }, { status: 404 });
    return NextResponse.json(await getCoreSummary(accountId));
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST /api/accounts/:id/core { symbol }
 * Mark a stock core, including one you don't own yet (selling puts to get in).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    if (!(await ownAccount(accountId, userId))) return NextResponse.json({ error: "Account not found" }, { status: 404 });
    const { symbol } = coreAddSchema.parse(await req.json());
    await prisma.$transaction(async (tx) => {
      const u = await tx.underlying.upsert({
        where: { accountId_symbol: { accountId, symbol } },
        create: { accountId, symbol },
        update: {},
      });
      await tx.corePlan.upsert({ where: { underlyingId: u.id }, create: { underlyingId: u.id }, update: {} });
      await markCore(tx, accountId, u.id);
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
