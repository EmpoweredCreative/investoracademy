import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/api-helpers";
import { readJson, stewardshipError } from "@/lib/stewardship/http";
import {
  connectionStatus,
  connectProvider,
  disconnectProvider,
} from "@/lib/stewardship/connections";

export const dynamic = "force-dynamic";
const provider = z.enum(["mercury", "tillage"]);

export async function GET() {
  try {
    const userId = await requireAuth();
    return NextResponse.json({ providers: await connectionStatus(userId) });
  } catch (e) {
    return stewardshipError(e);
  }
}

/** Save a read-only token. It is checked with one read call, encrypted, and never returned. */
export async function POST(req: Request) {
  try {
    const userId = await requireAuth();
    const b = await readJson(req);
    const result = await connectProvider(
      userId,
      provider.parse(b.provider),
      z.string().trim().min(8).max(500).parse(b.token),
    );
    return NextResponse.json(result, { status: 201 });
  } catch (e) {
    return stewardshipError(e);
  }
}

/** Disconnect: the stored token is erased and syncing stops. Records already imported stay. */
export async function DELETE(req: Request) {
  try {
    const userId = await requireAuth();
    await disconnectProvider(
      userId,
      provider.parse(new URL(req.url).searchParams.get("provider")),
    );
    return NextResponse.json({ ok: true });
  } catch (e) {
    return stewardshipError(e);
  }
}
