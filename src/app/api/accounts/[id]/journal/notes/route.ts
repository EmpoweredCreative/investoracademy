import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { journalNoteSchema } from "@/lib/validations";
import { resolveTradeKey } from "@/lib/journal/tradeKey";

/** GET /api/accounts/:id/journal/notes?tradeKey= — a trade's notes in time order. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    const tradeKey = req.nextUrl.searchParams.get("tradeKey");
    if (!tradeKey) return NextResponse.json({ error: "tradeKey is required" }, { status: 400 });
    const notes = await prisma.journalNote.findMany({
      where: { accountId, tradeKey, account: { userId } },
      orderBy: { occurredAt: "asc" },
    });
    return NextResponse.json(notes);
  } catch (error) {
    return handleApiError(error);
  }
}

/** POST { tradeKey, kind, body, occurredAt? } */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    const account = await prisma.account.findFirst({ where: { id: accountId, userId }, select: { id: true } });
    if (!account) return NextResponse.json({ error: "Account not found" }, { status: 404 });
    const input = journalNoteSchema.parse(await req.json());
    const tradeKey = await resolveTradeKey(accountId, input.tradeKey);
    if (!tradeKey) return NextResponse.json({ error: "Trade not found" }, { status: 404 });
    const note = await prisma.journalNote.create({
      data: {
        accountId,
        tradeKey,
        kind: input.kind,
        body: input.body,
        ...(input.occurredAt ? { occurredAt: new Date(input.occurredAt) } : {}),
      },
    });
    return NextResponse.json(note, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
