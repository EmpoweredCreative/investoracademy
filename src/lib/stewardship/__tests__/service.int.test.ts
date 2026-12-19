import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { makeUser, resetDb } from "@/test/db";
import {
  activateBudget,
  createBudget,
  createLine,
  deleteLine,
  lastBudgetId,
  listBudgets,
  listVersions,
  loadBudget,
  ownedBudget,
  rememberBudget,
  restoreVersion,
  snapshot,
  updateBudget,
  updateLine,
} from "../service";
import { applyProposal, applySuggestionEvidence, cancelProposal, createProposal, recalculateProposal } from "../proposals";
import { plannedFor, summarizeMonth } from "../plan";

const line = async (userId: string, budgetId: string, name: string) =>
  (await loadBudget(userId, budgetId)).lines.find((l) => l.name === name)!;

describe("budgets under one login (acceptance case 1)", () => {
  beforeEach(resetDb);

  it("keeps a personal and two business budgets isolated and remembers the selection", async () => {
    const owner = await makeUser("owner");
    const other = await makeUser("other");
    const home = await createBudget(owner.id, { kind: "PERSONAL", name: "Home", startMonth: "2027-01", estimatedIncome: 650000 });
    const studio = await createBudget(owner.id, { kind: "BUSINESS", name: "Studio", startMonth: "2027-01" });
    const shop = await createBudget(owner.id, { kind: "BUSINESS", name: "Shop", startMonth: "2027-01", start: "blank" });

    const salary = await line(owner.id, home.id, "Salary");
    expect(salary.amount).toBe(650000);
    const payroll = await line(owner.id, studio.id, "Payroll");
    await updateLine(owner.id, studio.id, payroll.id, { amount: 1200000 });
    await createLine(owner.id, shop.id, { group: "INCOME", name: "Online sales", amount: 300000 });

    for (let i = 0; i < 3; i++) {
      for (const b of [home, studio, shop]) {
        await rememberBudget(owner.id, b.id);
        expect(await lastBudgetId(owner.id)).toBe(b.id);
      }
    }
    // Reload from the database: each keeps its own values and draft step.
    expect((await line(owner.id, studio.id, "Payroll")).amount).toBe(1200000);
    expect((await loadBudget(owner.id, shop.id)).lines.map((l) => l.name)).toEqual(["Online sales"]);
    expect((await loadBudget(owner.id, home.id)).lines.find((l) => l.name === "Payroll")).toBeUndefined();
    expect((await listBudgets(owner.id)).map((b) => b.status)).toEqual(["DRAFT", "DRAFT", "DRAFT"]);

    // Another login can't read or change any of them by id.
    for (const b of [home, studio, shop]) {
      await expect(loadBudget(other.id, b.id)).rejects.toMatchObject({ status: 404 });
      await expect(updateLine(other.id, b.id, payroll.id, { amount: 1 })).rejects.toMatchObject({ status: 404 });
      await expect(rememberBudget(other.id, b.id)).rejects.toMatchObject({ status: 404 });
    }
    await expect(updateLine(owner.id, home.id, payroll.id, { amount: 1 })).rejects.toMatchObject({ status: 404 });
    expect(await lastBudgetId(other.id)).toBeNull();
  });
});

describe("manual path (acceptance case 2)", () => {
  beforeEach(resetDb);

  it("creates, saves a partial draft, resumes, activates, and edits one month without touching the next", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "PERSONAL", name: "Family", startMonth: "2027-01", start: "guided" });
    const housing = await line(u.id, b.id, "Housing");
    await updateLine(u.id, b.id, housing.id, { amount: 180000, dueDay: 1 });
    await updateBudget(u.id, b.id, { setupStep: "review" });

    // "Refresh": everything comes back from storage.
    let data = await loadBudget(u.id, b.id);
    expect(data.budget.setupStep).toBe("review");
    expect(data.lines.find((l) => l.name === "Housing")!.amount).toBe(180000);
    expect(data.lines.find((l) => l.name === "Groceries")!.amount).toBeNull();

    const salary = data.lines.find((l) => l.name === "Salary")!;
    await updateLine(u.id, b.id, salary.id, { amount: 520000 });
    data = await loadBudget(u.id, b.id);
    await activateBudget(u.id, b.id, data.budget.revision);
    data = await loadBudget(u.id, b.id);
    expect(data.budget.status).toBe("ACTIVE");

    // Edit a prior month only.
    await updateLine(u.id, b.id, housing.id, { amount: 200000 }, { scope: "month", month: "2027-02" }, data.budget.revision);
    data = await loadBudget(u.id, b.id);
    const h = data.lines.find((l) => l.name === "Housing")!;
    expect(plannedFor(h, "2027-02")).toBe(200000);
    expect(plannedFor(h, "2027-03")).toBe(180000);
    expect(plannedFor(h, "2027-01")).toBe(180000);

    // "This and future months" from April splits the line; earlier months keep their plan.
    await updateLine(u.id, b.id, h.id, { amount: 190000 }, { scope: "forward", month: "2027-04" }, data.budget.revision);
    data = await loadBudget(u.id, b.id);
    const series = data.lines.filter((l) => l.name === "Housing");
    expect(series).toHaveLength(2);
    const total = (m: string) => series.reduce((s, l) => s + (plannedFor(l, m) ?? 0), 0);
    expect([total("2027-02"), total("2027-03"), total("2027-04"), total("2027-12")]).toEqual([200000, 180000, 190000, 190000]);
  });

  it("refuses a save from a stale tab and activation of a version the user didn't see", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "PERSONAL", name: "Family", startMonth: "2027-01" });
    const data = await loadBudget(u.id, b.id);
    const groceries = data.lines.find((l) => l.name === "Groceries")!;
    await updateLine(u.id, b.id, groceries.id, { amount: 70000 }, {}, data.budget.revision); // tab A saves
    await expect(updateLine(u.id, b.id, groceries.id, { amount: 90000 }, {}, data.budget.revision)).rejects.toMatchObject({ status: 409 }); // tab B
    await expect(activateBudget(u.id, b.id, data.budget.revision)).rejects.toMatchObject({ status: 409 });
    expect((await line(u.id, b.id, "Groceries")).amount).toBe(70000);
  });
});

describe("AI proposes, the user decides (acceptance cases 5 and 6)", () => {
  beforeEach(resetDb);

  it("keeps overrides, removals, new lines and locks through a sync, a rerun, a reload and activation", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "BUSINESS", name: "Agency", startMonth: "2027-01", start: "blank" });
    const evidence = [
      { key: "hist:EXPENSE:software", group: "EXPENSE" as const, name: "Software", historicalAvg: 148000, suggested: 150000, reason: "6 of 6 months" },
      { key: "hist:EXPENSE:equipment", group: "EXPENSE" as const, name: "Equipment", historicalAvg: 40000, suggested: 40000, reason: "1 purchase" },
      { key: "hist:EXPENSE:payroll", group: "EXPENSE" as const, name: "Payroll", historicalAvg: 1100000, suggested: 1100000, reason: "6 of 6 months" },
    ];
    await applySuggestionEvidence(b.id, evidence, "2027-01");
    const software = await line(u.id, b.id, "Software");
    const equipment = await line(u.id, b.id, "Equipment");
    const payroll = await line(u.id, b.id, "Payroll");
    expect(software.amount).toBe(150000);

    await updateLine(u.id, b.id, software.id, { amount: 125000 });
    await deleteLine(u.id, b.id, equipment.id);
    await createLine(u.id, b.id, { group: "EXPENSE", name: "Coworking", amount: 35000 });
    await updateLine(u.id, b.id, payroll.id, { locked: true });

    // A sync and an AI rerun bring different numbers.
    const rerun = evidence.map((e) => ({ ...e, suggested: e.suggested + 10000, historicalAvg: e.historicalAvg + 10000 }));
    await applySuggestionEvidence(b.id, rerun, "2027-01");
    await applySuggestionEvidence(b.id, rerun, "2027-01");
    const loaded = await loadBudget(u.id, b.id); // reload
    await activateBudget(u.id, b.id, loaded.budget.revision);
    const after = await loadBudget(u.id, b.id);
    const names = after.lines.map((l) => l.name).sort();
    expect(names).toEqual(["Coworking", "Payroll", "Software"]);
    expect(after.lines.find((l) => l.name === "Software")!.amount).toBe(125000);
    expect(after.lines.find((l) => l.name === "Software")!.suggested).toBe(160000);
    expect(after.lines.find((l) => l.name === "Payroll")!.suggested).toBe(1100000); // locked: untouched
    expect(after.lines.find((l) => l.name === "Coworking")!.amount).toBe(35000);

    // Restore one suggestion; nothing else moves.
    await updateLine(u.id, b.id, software.id, { restoreSuggestion: true }, {}, after.budget.revision);
    const restored = await loadBudget(u.id, b.id);
    expect(restored.lines.find((l) => l.name === "Software")!.amount).toBe(160000);
    expect(restored.lines.find((l) => l.name === "Payroll")!.amount).toBe(1100000);
    expect(restored.lines.find((l) => l.name === "Coworking")!.amount).toBe(35000);
  });

  it("rejects all proposals, activates a manual plan, previews and cancels, then accepts one change", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "BUSINESS", name: "Studio", startMonth: "2027-01", start: "blank" });
    const rev = async () => (await ownedBudget(u.id, b.id)).revision;
    const marketing = (await createLine(u.id, b.id, { group: "EXPENSE", name: "Marketing", amount: 100000 })).line;
    const rent = (await createLine(u.id, b.id, { group: "EXPENSE", name: "Rent", amount: 250000 })).line;
    const reserve = (await createLine(u.id, b.id, { group: "ALLOCATION", name: "Reserve", amount: 100000 })).line;
    const revenue = (await createLine(u.id, b.id, { group: "INCOME", name: "Revenue", amount: 2000000 })).line;
    await updateLine(u.id, b.id, rent.id, { locked: true });

    const p0 = await createProposal(u.id, b.id, {
      source: "foresight",
      specs: [{ op: "set_amount", lineId: marketing.id, amount: 1, startMonth: "2027-01" }],
    });
    await cancelProposal(u.id, b.id, p0.id, "rejected");
    await activateBudget(u.id, b.id, await rev());
    expect((await line(u.id, b.id, "Marketing")).amount).toBe(100000);

    const specs = [
      { op: "add_line", group: "EXPENSE", name: "Developer salary", amount: 541667, schedule: "MONTHLY", startMonth: "2027-03", assumption: "$65,000 a year" },
      { op: "adjust_percent", lineId: marketing.id, percent: 20, startMonth: "2027-02" },
      { op: "set_amount", lineId: reserve.id, amount: 200000, startMonth: "2027-01" },
      { op: "set_amount", lineId: rent.id, amount: 1, startMonth: "2027-01" },
    ];
    const preview = await createProposal(u.id, b.id, { source: "foresight", prompt: "Hire a developer…", specs });
    expect(preview.changes[0].warnings[0]).toMatch(/payroll taxes/);
    expect(preview.changes[1]).toMatchObject({ before: 100000, after: 120000, monthlyCashImpact: -20000 });
    expect(preview.changes[3].blocked).toMatch(/locked/);
    // Previewing changed nothing.
    expect((await line(u.id, b.id, "Marketing")).amount).toBe(100000);
    await cancelProposal(u.id, b.id, preview.id);
    expect((await loadBudget(u.id, b.id)).lines).toHaveLength(4);

    const again = await createProposal(u.id, b.id, { source: "foresight", specs });
    // The budget changes before approval: the proposal is stale and must be recalculated.
    await updateLine(u.id, b.id, revenue.id, { note: "Q1 pipeline" });
    await expect(applyProposal(u.id, b.id, again.id, ["c2"])).rejects.toMatchObject({ code: "STALE" });
    const fresh = await recalculateProposal(u.id, b.id, again.id);
    expect(fresh.stale).toBe(false);
    const { proposal } = await applyProposal(u.id, b.id, again.id, ["c2"]);
    expect(proposal.status).toBe("partial");

    const data = await loadBudget(u.id, b.id);
    const mk = data.lines.filter((l) => l.name === "Marketing");
    const planned = (m: string) => mk.reduce((s, l) => s + (plannedFor(l, m) ?? 0), 0);
    expect([planned("2027-01"), planned("2027-02"), planned("2027-06")]).toEqual([100000, 120000, 120000]);
    expect(data.lines.find((l) => l.name === "Rent")!.amount).toBe(250000);
    expect(data.lines.find((l) => l.name === "Reserve")!.amount).toBe(100000);
    expect(data.lines.find((l) => l.name === "Developer salary")).toBeUndefined();
    expect(data.lines.find((l) => l.name === "Revenue")!.amount).toBe(2000000);
    const s = summarizeMonth(data.lines, [], "2027-02", "2027-02-01");
    expect(s.planned.unallocated).toBe(2000000 - 120000 - 250000 - 100000);
  });

  it("restores an earlier version and can undo the restore", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "PERSONAL", name: "Home", startMonth: "2027-01", start: "blank" });
    const l = (await createLine(u.id, b.id, { group: "EXPENSE", name: "Food", amount: 50000 })).line;
    const v = await snapshot(b.id, "checkpoint");
    await updateLine(u.id, b.id, l.id, { amount: 99000 });
    const versionsBefore = await listVersions(u.id, b.id);
    await restoreVersion(u.id, b.id, v.id);
    expect((await line(u.id, b.id, "Food")).amount).toBe(50000);
    const undo = (await listVersions(u.id, b.id)).find((x) => x.reason === "before-restore")!;
    await restoreVersion(u.id, b.id, undo.id);
    expect((await line(u.id, b.id, "Food")).amount).toBe(99000);
    expect(versionsBefore.length).toBeGreaterThan(0);
  });
});
