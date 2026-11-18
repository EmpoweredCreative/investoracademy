import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { journalAttachmentPatchSchema } from "@/lib/validations";

type Params = { params: Promise<{ id: string; attachmentId: string }> };

/** GET ?size=thumb|full — the image itself. Ids never change, so browsers can cache it for good. */
export async function GET(req: NextRequest, { params }: Params) {
  try {
    const userId = await requireAuth();
    const { id: accountId, attachmentId } = await params;
    const thumb = req.nextUrl.searchParams.get("size") === "thumb";
    const image = await prisma.journalAttachment.findFirst({
      where: { id: attachmentId, accountId, account: { userId } },
      select: { mimeType: true, thumb, bytes: !thumb }, // only the size asked for leaves the database
    });
    if (!image) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const body = thumb ? image.thumb : image.bytes;
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": image.mimeType,
        "Content-Length": String(body.length),
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/** PATCH { kind?, caption? } — move an image to another spot, or caption it. */
export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const userId = await requireAuth();
    const { id: accountId, attachmentId } = await params;
    const data = journalAttachmentPatchSchema.parse(await req.json());
    const { count } = await prisma.journalAttachment.updateMany({
      where: { id: attachmentId, accountId, account: { userId } },
      data,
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
    const { id: accountId, attachmentId } = await params;
    const { count } = await prisma.journalAttachment.deleteMany({
      where: { id: attachmentId, accountId, account: { userId } },
    });
    if (!count) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
