import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { journalNotePatchSchema } from "@/lib/validations";

type Params = { params: Promise<{ id: string; noteId: string }> };

/** PATCH { kind?, body?, occurredAt? } */
export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const userId = await requireAuth();
    const { id: accountId, noteId } = await params;
    const { occurredAt, ...rest } = journalNotePatchSchema.parse(await req.json());
    const { count } = await prisma.journalNote.updateMany({
      where: { id: noteId, accountId, account: { userId } },
      data: { ...rest, ...(occurredAt ? { occurredAt: new Date(occurredAt) } : {}) },
    });
    if (!count) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  try {
    const userId = await requireAuth();
    const { id: accountId, noteId } = await params;
    const { count } = await prisma.journalNote.deleteMany({ where: { id: noteId, accountId, account: { userId } } });
    if (!count) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
