/**
 * Acceptance case 9: Foundation is gone from navigation, old links land on the right
 * Stewardship view, existing clients open their own migrated budgets, and first-time
 * users get Create Budget.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { makeUser, resetDb } from "@/test/db";
import { SECTIONS, activeSection, sectionTools, toolHref } from "@/lib/sections";
import nextConfig from "../../../../next.config";

let currentUser: string | null = null;
vi.mock("@/lib/api-helpers", () => ({
  requireAuth: async () => {
    if (!currentUser) throw new Error("UNAUTHORIZED");
    return currentUser;
  },
}));
const budgetsRoute = await import("@/app/api/stewardship/budgets/route");
const budgetRoute = await import("@/app/api/stewardship/budgets/[id]/route");

async function getBudgets(userId: string | null) {
  currentUser = userId;
  const res = await budgetsRoute.GET();
  return { status: res.status, body: await res.json() };
}

describe("navigation cutover", () => {
  beforeEach(resetDb);

  it("has no Foundation entry and every Stewardship tool points under /stewardship", () => {
    expect(SECTIONS.map((s) => s.label)).toEqual(["Stewardship", "Trader's Corner"]);
    const stewardship = SECTIONS[0];
    const hrefs = sectionTools(stewardship).map((t) => toolHref(stewardship, t, null));
    // Debt lives in budget lines now; its page stays reachable from links but not the menu.
    expect(hrefs).toEqual(["/stewardship", "/stewardship/net-worth", "/stewardship/foresight", "/stewardship/debt-consolidation", "/stewardship/statements"]);
    expect(sectionTools(stewardship).map((t) => t.label)).not.toContain("Monthly Budget");
    expect(activeSection("/foundation/budget")?.key).toBe("stewardship");
  });

  it("redirects every old Foundation link to the matching Stewardship view", async () => {
    const rules = await nextConfig.redirects!();
    const resolve = (path: string) => {
      for (const r of rules) {
        const pattern = "^" + r.source.replace(/:tool\(([^)]+)\)/, "(?<tool>$1)").replace(/:rest\*/, ".*") + "$";
        const m = path.match(new RegExp(pattern));
        if (m) return { to: r.destination.replace(":tool", m.groups?.tool ?? ""), permanent: r.permanent };
      }
      return null;
    };
    expect(resolve("/foundation")).toEqual({ to: "/stewardship", permanent: false });
    expect(resolve("/foundation/budget")?.to).toBe("/stewardship/budget");
    expect(resolve("/foundation/business")?.to).toBe("/stewardship/budget?kind=business");
    expect(resolve("/foundation/advisor")?.to).toBe("/stewardship/foresight");
    for (const t of ["debt", "net-worth", "debt-consolidation", "statements"]) expect(resolve(`/foundation/${t}`)?.to).toBe(`/stewardship/${t}`);
    expect(resolve("/foundation/anything-else")?.to).toBe("/stewardship");
  });

  it("opens existing clients in their own migrated budgets and new users with nothing to pick", async () => {
    const existing = await makeUser("existing");
    await prisma.incomeSource.create({ data: { userId: existing.id, name: "Paycheck", type: "SALARY", amount: 5000, netAmount: 4000, frequency: "MONTHLY" } });
    await prisma.bill.create({ data: { userId: existing.id, name: "Rent", category: "HOUSING", amount: 1500, frequency: "MONTHLY" } });
    const other = await makeUser("other");
    await prisma.bill.create({ data: { userId: other.id, name: "Their rent", category: "HOUSING", amount: 900, frequency: "MONTHLY" } });
    const fresh = await makeUser("fresh");

    expect((await getBudgets(null)).status).toBe(401);

    const first = await getBudgets(existing.id);
    expect(first.status).toBe(200);
    expect(first.body.budgets).toHaveLength(1);
    expect(first.body.budgets[0]).toMatchObject({ kind: "PERSONAL", status: "ACTIVE", origin: "foundation" });
    expect(first.body.lastBudgetId).toBe(first.body.budgets[0].id);

    // Visiting again doesn't duplicate anything.
    const again = await getBudgets(existing.id);
    expect(again.body.budgets.map((b: { id: string }) => b.id)).toEqual(first.body.budgets.map((b: { id: string }) => b.id));

    // The budget's lines are the client's own.
    currentUser = existing.id;
    const loaded = await (await budgetRoute.GET(new Request("http://t/x"), { params: Promise.resolve({ id: first.body.lastBudgetId }) })).json();
    expect(loaded.lines.map((l: { name: string }) => l.name).sort()).toEqual(["Paycheck", "Rent"]);

    // Another client can't open it by id, and sees only their own.
    currentUser = other.id;
    const denied = await budgetRoute.GET(new Request("http://t/x"), { params: Promise.resolve({ id: first.body.lastBudgetId }) });
    expect(denied.status).toBe(404);
    const theirs = await getBudgets(other.id);
    expect(theirs.body.budgets).toHaveLength(1);
    expect(theirs.body.budgets[0].id).not.toBe(first.body.lastBudgetId);

    // A first-time user has no budgets, so the app shows Create Budget.
    const none = await getBudgets(fresh.id);
    expect(none.body).toMatchObject({ budgets: [], lastBudgetId: null });
  });

  it("rejects actions on another user's budget and unknown actions", async () => {
    const a = await makeUser("a");
    const b = await makeUser("b");
    currentUser = a.id;
    const created = await (await budgetsRoute.POST(new Request("http://t/x", { method: "POST", body: JSON.stringify({ kind: "BUSINESS", name: "Studio", startMonth: "2026-12" }) }))).json();
    const id = created.budget.id;
    currentUser = b.id;
    const post = (body: unknown) => budgetRoute.POST(new Request("http://t/x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
    expect((await post({ action: "line.create", input: { group: "EXPENSE", name: "Sneaky" } })).status).toBe(404);
    expect((await post({ action: "activate", revision: 0 })).status).toBe(404);
    currentUser = a.id;
    const bad = await post({ action: "drop.tables" });
    expect(bad.status).toBe(400);
    expect(await prisma.budgetLine.count({ where: { budgetId: id, name: "Sneaky" } })).toBe(0);
  });
});
