import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { journalAttachmentKindSchema } from "@/lib/validations";
import { resolveTradeKey } from "@/lib/journal/tradeKey";
import { MAX_IMAGE_BYTES, MAX_THUMB_BYTES, sniffImageType } from "@/lib/journal/images";

/** What the page needs to lay out an image; the bytes come from /attachments/:id. */
const META = { id: true, kind: true, caption: true, mimeType: true, width: true, height: true, size: true, createdAt: true } as const;

/** GET /api/accounts/:id/journal/attachments?tradeKey= — a trade's screenshots, oldest first. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    const tradeKey = req.nextUrl.searchParams.get("tradeKey");
    if (!tradeKey) return NextResponse.json({ error: "tradeKey is required" }, { status: 400 });
    const attachments = await prisma.journalAttachment.findMany({
      where: { accountId, tradeKey, account: { userId } },
      select: META,
      orderBy: { createdAt: "asc" },
    });
    return NextResponse.json(attachments);
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * POST multipart { tradeKey, kind, caption?, width, height, file, thumb }.
 * The browser has already shrunk the image (see prepareImage); this checks it
 * really is an image and within size before storing it.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    const account = await prisma.account.findFirst({ where: { id: accountId, userId }, select: { id: true } });
    if (!account) return NextResponse.json({ error: "Account not found" }, { status: 404 });

    const form = await req.formData();
    const tradeKey = await resolveTradeKey(accountId, String(form.get("tradeKey") ?? ""));
    if (!tradeKey) return NextResponse.json({ error: "Trade not found" }, { status: 404 });
    const kind = journalAttachmentKindSchema.parse(form.get("kind") ?? "OTHER");
    const caption = String(form.get("caption") ?? "").trim().slice(0, 500) || null;
    const file = form.get("file");
    const thumb = form.get("thumb");
    if (!(file instanceof Blob) || !(thumb instanceof Blob)) {
      return NextResponse.json({ error: "An image and its thumbnail are required" }, { status: 400 });
    }
    if (file.size > MAX_IMAGE_BYTES || thumb.size > MAX_THUMB_BYTES) {
      return NextResponse.json({ error: "Image is too large" }, { status: 413 });
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const thumbBytes = new Uint8Array(await thumb.arrayBuffer());
    const mimeType = sniffImageType(bytes);
    if (!mimeType || !sniffImageType(thumbBytes)) {
      return NextResponse.json({ error: "That file isn't a PNG, JPEG, WebP or GIF image" }, { status: 415 });
    }

    const created = await prisma.journalAttachment.create({
      data: {
        accountId,
        tradeKey,
        kind,
        caption,
        mimeType,
        width: Math.max(0, Math.round(Number(form.get("width")) || 0)),
        height: Math.max(0, Math.round(Number(form.get("height")) || 0)),
        size: bytes.length,
        bytes,
        thumb: thumbBytes,
      },
      select: META,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
