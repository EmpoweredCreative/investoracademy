import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";

/** POST — you decided against the trade. The plan stays in the journal for review. Posting again reopens it. */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string; planId: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId, planId } = await params;
    const plan = await prisma.tradePlan.findFirst({ where: { id: planId, accountId, account: { userId } }, select: { id: true, status: true } });
    if (!plan) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
    if (plan.status !== "DRAFT" && plan.status !== "NOT_TAKEN") return NextResponse.json({ error: "This plan is already closed" }, { status: 409 });
    const status = plan.status === "DRAFT" ? "NOT_TAKEN" : "DRAFT";
    await prisma.tradePlan.update({ where: { id: plan.id }, data: { status } });
    return NextResponse.json({ status });
  } catch (error) {
    return handleApiError(error);
  }
}
