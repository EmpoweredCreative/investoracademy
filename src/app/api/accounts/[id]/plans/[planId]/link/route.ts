import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { Prisma } from "@prisma/client";
import { applyPlanToLegs } from "@/lib/journal/applyPlan";
import type { StoredSuggestion } from "@/lib/journal/linkPlans";

type Params = { params: Promise<{ id: string; planId: string }> };
const WINDOW_DAYS = 10;

/**
 * GET — recent Schwab option fills on the plan's symbol that aren't linked to a plan yet,
 * one entry per trade (a spread's legs together), for "Link to a Schwab fill".
 */
export async function GET(_req: NextRequest, { params }: Params) {
  try {
    const userId = await requireAuth();
    const { id: accountId, planId } = await params;
    const plan = await prisma.tradePlan.findFirst({ where: { id: planId, accountId, account: { userId } } });
    if (!plan) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
    const since = new Date(Math.min(plan.createdAt.getTime(), Date.now()) - WINDOW_DAYS * 864e5);
    const planIds = new Set((await prisma.tradePlan.findMany({ where: { accountId }, select: { id: true } })).map((p) => p.id));
    const legs = await prisma.strategyInstance.findMany({
      where: { accountId, underlyingId: plan.underlyingId, instrumentType: "OPTION", createdAt: { gte: since }, journalTrade: { isNot: null } },
      include: { journalTrade: { select: { entryDateTime: true, entryPrice: true } } },
      orderBy: { createdAt: "asc" },
    });
    const trades = new Map<string, typeof legs>();
    for (const l of legs) {
      if (l.strategyGroupId && planIds.has(l.strategyGroupId)) continue;
      const key = l.strategyGroupId ?? l.id;
      trades.set(key, [...(trades.get(key) ?? []), l]);
    }
    return NextResponse.json(
      [...trades.entries()].map(([key, ls]) => ({
        key,
        strategyType: ls[0].strategyType,
        openedAt: ls[0].journalTrade?.entryDateTime ?? ls[0].createdAt,
        instanceIds: ls.map((l) => l.id),
        legs: ls.map((l) => ({
          side: l.longShort === "SHORT" ? "SELL" : "BUY",
          quantity: l.quantity.toNumber(),
          strike: l.strike?.toNumber() ?? null,
          callPut: l.callPut,
          expiration: l.expiration?.toISOString().slice(0, 10) ?? null,
          price: l.journalTrade?.entryPrice?.toNumber() ?? null,
        })),
      }))
    );
  } catch (error) {
    return handleApiError(error);
  }
}

/** POST { instanceIds } — this plan was carried out by these fills. */
export async function POST(req: NextRequest, { params }: Params) {
  try {
    const userId = await requireAuth();
    const { id: accountId, planId } = await params;
    const { instanceIds } = z.object({ instanceIds: z.array(z.string().min(1)).min(1).max(8) }).parse(await req.json());
    const plan = await prisma.tradePlan.findFirst({ where: { id: planId, accountId, account: { userId } } });
    if (!plan) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
    if (plan.status === "FILLED") return NextResponse.json({ error: "This plan is already linked to its fill" }, { status: 409 });
    try {
      const result = await prisma.$transaction((tx) => applyPlanToLegs(tx, plan, instanceIds));
      return NextResponse.json(result);
    } catch (e) {
      if (e instanceof Error && e.message !== "NOT_FOUND" && e.message.startsWith("That fill")) {
        return NextResponse.json({ error: e.message }, { status: 409 });
      }
      throw e;
    }
  } catch (error) {
    return handleApiError(error);
  }
}

/** DELETE — "Not this one": drop the suggested fill and never suggest it for this plan again. */
export async function DELETE(_req: NextRequest, { params }: Params) {
  try {
    const userId = await requireAuth();
    const { id: accountId, planId } = await params;
    const plan = await prisma.tradePlan.findFirst({ where: { id: planId, accountId, account: { userId } }, select: { id: true, suggestion: true } });
    if (!plan) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
    const s = (plan.suggestion ?? {}) as StoredSuggestion;
    const dismissedIds = [...new Set([...(s.dismissedIds ?? []), ...(s.instanceIds ?? [])])];
    await prisma.tradePlan.update({ where: { id: plan.id }, data: { suggestion: { dismissedIds } as Prisma.InputJsonValue } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
