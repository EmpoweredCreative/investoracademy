/**
 * Shared response handling for Stewardship routes. Known errors keep their message and
 * status; anything unexpected is logged by name only and answered with a generic message,
 * so tokens, SQL and file contents never reach the browser or the logs.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { StewardshipError } from "./service";
import { ProviderError } from "./providers";

export function stewardshipError(error: unknown): NextResponse {
  if (error instanceof Error && error.message === "UNAUTHORIZED") {
    return NextResponse.json(
      { error: "Sign in again to continue." },
      { status: 401 },
    );
  }
  if (error instanceof Error && error.message === "NOT_FOUND") {
    return NextResponse.json(
      { error: "Not found", code: "NOT_FOUND" },
      { status: 404 },
    );
  }
  if (error instanceof StewardshipError) {
    return NextResponse.json(
      { error: error.message, code: error.code, detail: error.detail },
      { status: error.status },
    );
  }
  if (error instanceof ProviderError) {
    return NextResponse.json(
      { error: error.message, code: "PROVIDER" },
      { status: error.status },
    );
  }
  if (error instanceof z.ZodError) {
    const first = error.issues[0];
    const where = first?.path?.length ? `${first.path.join(".")}: ` : "";
    return NextResponse.json(
      {
        error: `${where}${first?.message ?? "Check the values and try again."}`,
        code: "INVALID",
      },
      { status: 400 },
    );
  }
  console.error(
    "[stewardship]",
    error instanceof Error ? error.name : typeof error,
  );
  return NextResponse.json(
    { error: "Something went wrong. Your saved work is unchanged; try again." },
    { status: 500 },
  );
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object"
      ? (body as Record<string, unknown>)
      : {};
  } catch {
    throw new StewardshipError("The request body wasn't valid JSON.");
  }
}
