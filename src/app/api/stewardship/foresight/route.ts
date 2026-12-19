import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/api-helpers";
import { readJson, stewardshipError } from "@/lib/stewardship/http";
import {
  foresightStatus,
  setForesightConsent,
} from "@/lib/stewardship/foresight";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const userId = await requireAuth();
    return NextResponse.json(await foresightStatus(userId));
  } catch (e) {
    return stewardshipError(e);
  }
}

/** Turn Foresight on (consent to send budget lines to the AI provider) or off. */
export async function POST(req: Request) {
  try {
    const userId = await requireAuth();
    await setForesightConsent(
      userId,
      z.boolean().parse((await readJson(req)).consent),
    );
    return NextResponse.json(await foresightStatus(userId));
  } catch (e) {
    return stewardshipError(e);
  }
}
