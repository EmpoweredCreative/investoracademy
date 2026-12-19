import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-helpers";
import { stewardshipError } from "@/lib/stewardship/http";
import { StewardshipError } from "@/lib/stewardship/service";
import { createImport, listImports } from "@/lib/stewardship/import/importer";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  try {
    const userId = await requireAuth();
    const { id } = await params;
    return NextResponse.json({ imports: await listImports(userId, id) });
  } catch (e) {
    return stewardshipError(e);
  }
}

/** Upload a spreadsheet. It is stored with the import so it can be re-read; nothing is written to the plan until commit. */
export async function POST(req: Request, { params }: Ctx) {
  try {
    const userId = await requireAuth();
    const { id } = await params;
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file === "string")
      throw new StewardshipError("Choose a file to upload.");
    if (file.size > 10 * 1024 * 1024)
      throw new StewardshipError("That file is over 10 MB.");
    const result = await createImport(userId, id, {
      name: file.name,
      bytes: Buffer.from(await file.arrayBuffer()),
    });
    return NextResponse.json(result, { status: 201 });
  } catch (e) {
    return stewardshipError(e);
  }
}
