import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { PROVIDER, syncSimplefin } from "@/lib/simplefin/sync";

export const maxDuration = 300;

/** Vercel Cron: refresh every SimpleFIN connection (balances and payments). Protected by CRON_SECRET. */
export async function GET(req: NextRequest) {
  if (process.env.CRON_SECRET && req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const creds = await prisma.apiCredential.findMany({ where: { provider: PROVIDER }, select: { userId: true } });
  const results = { synced: 0, failed: 0 };
  for (const { userId } of creds) {
    try {
      await syncSimplefin(userId);
      results.synced++;
    } catch {
      results.failed++; // saved on the credential as lastError
    }
  }
  return NextResponse.json(results);
}
