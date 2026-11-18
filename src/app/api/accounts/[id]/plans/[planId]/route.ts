import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { tradePlanPatchSchema } from "@/lib/validations";
import { inferStrategy } from "@/lib/journal/strategy";
import { expireStalePlans, serializePlan } from "@/lib/journal/plans";

type Params = { params: Promise<{ id: string; planId: string }> };

async function findPlan(userId: string, accountId: string, planId: string) {
  return prisma.tradePlan.findFirst({
    where: { id: planId, accountId, account: { userId } },
    include: { underlying: { select: { symbol: true } } },
  });
}

export async function GET(_req: NextRequest, { params }: Params) {
  try {
    const userId = await requireAuth();
    const { id: accountId, planId } = await params;
    await expireStalePlans(accountId);
    const plan = await findPlan(userId, accountId, planId);
    if (!plan) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
    return NextResponse.json(serializePlan(plan));
  } catch (error) {
    return handleApiError(error);
  }
}

/** PATCH — change a draft (legs, size, limit, thesis, target, stop). Placed or closed plans are history. */
export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const userId = await requireAuth();
    const { id: accountId, planId } = await params;
    const plan = await findPlan(userId, accountId, planId);
    if (!plan) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
    if (plan.status !== "DRAFT") return NextResponse.json({ error: "Only a draft plan can be changed" }, { status: 409 });
    const input = tradePlanPatchSchema.parse(await req.json());
    const updated = await prisma.tradePlan.update({
      where: { id: plan.id },
      data: {
        ...input,
        ...(input.legs
          ? {
              strategyType: inferStrategy(
                input.legs.map((l) => ({ callPut: l.callPut, strike: l.strike, short: l.side === "SELL" })),
                new Date(`${input.legs[0].expiration}T20:00:00Z`),
                0
              ),
            }
          : {}),
      },
      include: { underlying: { select: { symbol: true } } },
    });
    return NextResponse.json(serializePlan(updated));
  } catch (error) {
    return handleApiError(error);
  }
}

/** DELETE — discard a plan that never filled, with its screenshots and notes. */
export async function DELETE(_req: NextRequest, { params }: Params) {
  try {
    const userId = await requireAuth();
    const { id: accountId, planId } = await params;
    const plan = await findPlan(userId, accountId, planId);
    if (!plan) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
    if (plan.status === "FILLED") return NextResponse.json({ error: "A filled plan is part of its trade's journal" }, { status: 409 });
    await prisma.$transaction([
      prisma.journalAttachment.deleteMany({ where: { accountId, tradeKey: plan.id } }),
      prisma.journalNote.deleteMany({ where: { accountId, tradeKey: plan.id } }),
      prisma.tradePlan.delete({ where: { id: plan.id } }),
    ]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
