import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { tradePlanSchema } from "@/lib/validations";
import { inferStrategy } from "@/lib/journal/strategy";
import { getEnvironmentSnapshotForTrade } from "@/lib/services/disciplineEngine";
import { expireStalePlans, serializePlan } from "@/lib/journal/plans";

/** GET /api/accounts/:id/plans?status=DRAFT — the account's trade plans, newest first. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    const account = await prisma.account.findFirst({ where: { id: accountId, userId }, select: { id: true } });
    if (!account) return NextResponse.json({ error: "Account not found" }, { status: 404 });
    await expireStalePlans(accountId);
    const status = req.nextUrl.searchParams.get("status");
    const plans = await prisma.tradePlan.findMany({
      where: { accountId, ...(status ? { status: status as never } : {}) },
      include: { underlying: { select: { symbol: true } } },
      orderBy: { createdAt: "desc" },
    });
    // Which screenshot spots each plan has filled, and how many notes, for the journal's badges.
    const ids = plans.map((p) => p.id);
    const [kinds, notes] = await Promise.all([
      prisma.journalAttachment.groupBy({ by: ["tradeKey", "kind"], where: { accountId, tradeKey: { in: ids } } }),
      prisma.journalNote.groupBy({ by: ["tradeKey"], where: { accountId, tradeKey: { in: ids } }, _count: { _all: true } }),
    ]);
    return NextResponse.json(
      plans.map((p) => ({
        ...serializePlan(p),
        media: {
          kinds: kinds.filter((k) => k.tradeKey === p.id).map((k) => k.kind),
          notes: notes.find((n) => n.tradeKey === p.id)?._count._all ?? 0,
        },
      }))
    );
  } catch (error) {
    return handleApiError(error);
  }
}

/** POST — save a plan built on the Trading Desk as a DRAFT. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    const account = await prisma.account.findFirst({ where: { id: accountId, userId }, select: { id: true } });
    if (!account) return NextResponse.json({ error: "Account not found" }, { status: 404 });
    const input = tradePlanSchema.parse(await req.json());

    const underlying = await prisma.underlying.upsert({
      where: { accountId_symbol: { accountId, symbol: input.symbol } },
      create: { accountId, symbol: input.symbol },
      update: {},
      include: { stockLots: { where: { remaining: { gt: 0 } }, select: { remaining: true } } },
    });
    const shares = underlying.stockLots.reduce((s, l) => s + l.remaining.toNumber(), 0);
    const strategyType = inferStrategy(
      input.legs.map((l) => ({ callPut: l.callPut, strike: l.strike, short: l.side === "SELL" })),
      new Date(`${input.legs[0].expiration}T20:00:00Z`),
      shares
    );
    const env = await getEnvironmentSnapshotForTrade(accountId, new Date());

    const plan = await prisma.tradePlan.create({
      data: {
        accountId,
        underlyingId: underlying.id,
        strategyType,
        legs: input.legs,
        quantity: input.quantity,
        limitPrice: input.limitPrice,
        thesis: input.thesis ?? null,
        targetPrice: input.targetPrice ?? null,
        stopPrice: input.stopPrice ?? null,
        spotAtPlan: input.spotAtPlan ?? null,
        sectorEtf: input.sectorEtf ?? null,
        sectorBias: input.sectorBias ?? null,
        ...env,
      },
      include: { underlying: { select: { symbol: true } } },
    });
    return NextResponse.json(serializePlan(plan), { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
