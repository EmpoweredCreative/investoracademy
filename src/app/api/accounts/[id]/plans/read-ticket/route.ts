import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth, handleApiError } from "@/lib/api-helpers";
import { aiErrorResponse, askStructured, imageBlock } from "@/lib/ai/journalAi";
import { MAX_IMAGE_BYTES, sniffImageType } from "@/lib/journal/images";
import { TICKET_PROMPT, orderTicketSchema, toPlanDraft } from "@/lib/journal/ticket";

export const maxDuration = 60;

/**
 * POST multipart { file } — Claude reads an order-entry screenshot and returns a
 * plan draft (symbol, legs, size, limit) for you to check. Nothing is saved here.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireAuth();
    const { id: accountId } = await params;
    const account = await prisma.account.findFirst({ where: { id: accountId, userId }, select: { id: true } });
    if (!account) return NextResponse.json({ error: "Account not found" }, { status: 404 });

    const file = (await req.formData()).get("file");
    if (!(file instanceof Blob)) return NextResponse.json({ error: "Attach the order ticket screenshot" }, { status: 400 });
    if (file.size > MAX_IMAGE_BYTES) return NextResponse.json({ error: "Image is too large" }, { status: 413 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mediaType = sniffImageType(bytes);
    if (!mediaType) return NextResponse.json({ error: "That file isn't a PNG, JPEG, WebP or GIF image" }, { status: 415 });

    const { output, usage } = await askStructured({
      schema: orderTicketSchema,
      system: TICKET_PROMPT,
      effort: "low",
      maxTokens: 4000,
      content: [imageBlock(bytes, mediaType), { type: "text", text: "Read this order ticket." }],
    });
    const draft = toPlanDraft(output);
    if (!draft) {
      return NextResponse.json(
        { error: "That doesn't look like an option order ticket Claude could read. Fill the plan in by hand instead.", unclear: output.unclear },
        { status: 422 }
      );
    }
    return NextResponse.json({ draft, usage });
  } catch (error) {
    const ai = aiErrorResponse(error);
    return ai ? NextResponse.json({ error: ai.error }, { status: ai.status }) : handleApiError(error);
  }
}
