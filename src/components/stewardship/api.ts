"use client";

/** Thin client for the Stewardship API. Errors carry the server's message, status and code. */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public detail?: unknown
  ) {
    super(message);
  }
}

export async function request<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: init.body instanceof FormData ? init.headers : { "Content-Type": "application/json", ...init.headers },
      cache: "no-store",
    });
  } catch {
    throw new ApiError("You appear to be offline. Your last saved version is safe; try again when you're connected.", 0, "OFFLINE");
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status, body.code, body.detail);
  return body as T;
}

export const budgetAction = <T = unknown>(budgetId: string, action: string, body: Record<string, unknown> = {}) =>
  request<T>(`/api/stewardship/budgets/${budgetId}`, { method: "POST", body: JSON.stringify({ action, ...body }) });
