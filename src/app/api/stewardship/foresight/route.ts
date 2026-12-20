import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/api-helpers";
import { readJson, stewardshipError } from "@/lib/stewardship/http";
import {
  foresightStatus,
  setActivityConsent,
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

/**
 * Turn Foresight on (consent to send budget lines to the AI provider) or off, or
 * separately allow it to read a payee summary of bank activity.
 */
export async function POST(req: Request) {
  try {
    const userId = await requireAuth();
    const body = await readJson(req);
    if (body.activityConsent !== undefined) {
      await setActivityConsent(userId, z.boolean().parse(body.activityConsent));
    } else {
      const on = z.boolean().parse(body.consent);
      await setForesightConsent(userId, on);
      // Turning Foresight off also withdraws permission to read activity.
      if (!on) await setActivityConsent(userId, false);
    }
    return NextResponse.json(await foresightStatus(userId));
  } catch (e) {
    return stewardshipError(e);
  }
}
