import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { makeUser, resetDb } from "@/test/db";
import { buildXlsx, type FixtureCell } from "@/test/xlsxFixture";
import { commitImport, createImport, previewImport, rollbackImport } from "../import/importer";
import { createBudget, loadBudget, updateLine, updateTransaction } from "../service";
import { summarizeMonth } from "../plan";
import { readWorkbook } from "../import/xlsx";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const twelve = (v: number) => MONTHS.map(() => v);

/** A family budget workbook: 12 month columns, sections, SUM totals, an ambiguous row, and an Actuals sheet. */
function workbook() {
  const plan: FixtureCell[][] = [
    ["Category", ...MONTHS, "Total"],
    ["Misc household", ...twelve(100), { f: "SUM(B2:M2)", v: 1200 }], // before any section: ambiguous
    ["Income"],
    ["Salary", ...twelve(6000), { f: "SUM(B4:M4)", v: 72000 }],
    ["Expenses"],
    ["Rent", ...twelve(1800), { f: "SUM(B6:M6)", v: 21600 }],
    ["Groceries", 600, 600, 650, 600, 600, 600, 600, 600, 600, 600, 600, 900, { f: "SUM(B7:M7)", v: 7550 }],
    ["Total expenses", ...MONTHS.map((_, i) => ({ f: `SUM(${String.fromCharCode(66 + i)}6:${String.fromCharCode(66 + i)}7)`, v: i === 2 ? 2450 : i === 11 ? 2700 : 2400 })), { f: "SUM(N6:N7)", v: 29150 }],
    ["Net", ...twelve(3600), null],
  ];
  const actuals: FixtureCell[][] = [
    ["Actual"],
    ["Category", "Jan 2027", "Feb 2027"],
    ["Income"],
    ["Salary", 6000, 6100],
    ["Expenses"],
    ["Rent", 1800, 1800],
    ["Groceries", 640, 575],
    ["Total", { f: "SUM(B6:B7)", v: 2440 }, { f: "SUM(C6:C7)", v: 2375 }],
  ];
  return buildXlsx([
    { name: "Plan 2027", rows: plan },
    { name: "Actuals", rows: actuals },
  ]);
}

describe("spreadsheet import (acceptance case 3)", () => {
  beforeEach(resetDb);

  it("reads cached formula results without evaluating anything", () => {
    const wb = readWorkbook(workbook());
    expect(wb.sheets.map((s) => s.name)).toEqual(["Plan 2027", "Actuals"]);
    expect(wb.sheets[0].rows[1][13]).toMatchObject({ value: 1200, formula: true });
    expect(wb.hasMacros).toBe(false);
  });

  it("maps 12 month columns, skips totals, resolves an ambiguous row, and imports twice without duplicates", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "PERSONAL", name: "Family", startMonth: "2027-01", start: "blank" });
    const file = { name: "family-budget.xlsx", bytes: workbook() };

    const first = await createImport(u.id, b.id, file);
    const planMap = first.mapping.sheets.find((s) => s.sheet === "Plan 2027")!;
    expect(planMap.kind).toBe("monthly");
    expect(planMap.monthCols).toHaveLength(12);
    expect(planMap.monthCols!.every((c) => c.layer === "planned")).toBe(true);
    expect(first.mapping.sheets.find((s) => s.sheet === "Actuals")!.monthCols!.every((c) => c.layer === "actual")).toBe(true);
    const excluded = first.preview.records.filter((r) => r.disposition === "excluded").map((r) => (r.type === "plan" ? r.name : r.description));
    expect(excluded).toEqual(expect.arrayContaining(["Total expenses", "Net"]));
    const ambiguous = first.preview.records.filter((r) => r.disposition === "unresolved");
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0].type === "plan" && ambiguous[0].name).toBe("Misc household");

    // Correct the mapping: the ambiguous row is an expense.
    const fixed = { ...first.mapping, sheets: first.mapping.sheets.map((s) => (s.sheet === "Plan 2027" ? { ...s, rowOverrides: { "1": { group: "EXPENSE" as const } } } : s)) };
    const p2 = await previewImport(u.id, b.id, first.batch.id, fixed);
    expect(p2.preview.counts.unresolved).toBe(0);
    const r1 = await commitImport(u.id, b.id, first.batch.id);
    expect(r1.createdLines).toBe(4);
    expect(r1.transactions).toBe(6);

    // Second import of the same file.
    const again = await createImport(u.id, b.id, file);
    expect(again.alreadyImported).not.toBeNull();
    expect(again.preview.records.filter((r) => r.type === "actual" && r.disposition === "accepted")).toHaveLength(0);
    await previewImport(u.id, b.id, again.batch.id, fixed);
    await commitImport(u.id, b.id, again.batch.id);

    const data = await loadBudget(u.id, b.id);
    expect(data.lines.map((l) => l.name).sort()).toEqual(["Groceries", "Misc household", "Rent", "Salary"]);
    expect(data.transactions).toHaveLength(6);
    const mar = summarizeMonth(data.lines, data.transactions, "2027-03", "2027-03-01");
    expect(mar.planned.income).toBe(600000);
    expect(mar.planned.expenses).toBe(100 * 100 + 180000 + 65000); // detail only, never the total row
    const dec = summarizeMonth(data.lines, data.transactions, "2027-12", "2027-12-01");
    expect(dec.planned.expenses).toBe(10000 + 180000 + 90000);
    const jan = summarizeMonth(data.lines, data.transactions, "2027-01", "2027-02-15");
    expect(jan.actual.income).toBe(600000);
    expect(jan.actual.expenses).toBe(244000);
  });

  it("rolls back a batch but keeps a transaction annotated afterwards and a line edited afterwards", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "PERSONAL", name: "Family", startMonth: "2027-01", start: "blank" });
    const batch = await createImport(u.id, b.id, { name: "family.xlsx", bytes: workbook() });
    const fixed = { ...batch.mapping, sheets: batch.mapping.sheets.map((s) => (s.sheet === "Plan 2027" ? { ...s, rowOverrides: { "1": { skip: true } } } : s)) };
    await previewImport(u.id, b.id, batch.batch.id, fixed);
    await commitImport(u.id, b.id, batch.batch.id);
    let data = await loadBudget(u.id, b.id);
    const rent = data.lines.find((l) => l.name === "Rent")!;
    await updateLine(u.id, b.id, rent.id, { amount: 185000 });
    const groceriesJan = data.transactions.find((t) => t.description.startsWith("Groceries (2027-01"))!;
    await updateTransaction(u.id, b.id, groceriesJan.id, { note: "Includes the party" });

    const rb = await rollbackImport(u.id, b.id, batch.batch.id);
    expect(rb.keptTransactions).toBe(1);
    expect(rb.keptLines).toBe(1);
    data = await loadBudget(u.id, b.id);
    expect(data.lines.map((l) => l.name)).toEqual(["Rent"]);
    expect(data.lines[0].amount).toBe(185000);
    expect(data.transactions.map((t) => t.note)).toEqual(["Includes the party"]);
    expect(await prisma.budgetImportBatch.count({ where: { budgetId: b.id, status: "rolled_back" } })).toBe(1);
  });

  it("refuses files it can't read safely", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "PERSONAL", name: "Family", startMonth: "2027-01", start: "blank" });
    await expect(createImport(u.id, b.id, { name: "budget.xls", bytes: Buffer.from("x") })).rejects.toThrow(/xlsx or CSV/);
    await expect(createImport(u.id, b.id, { name: "budget.xlsx", bytes: Buffer.from("not a zip") })).rejects.toThrow(/valid .xlsx/);
    await expect(createImport(u.id, b.id, { name: "big.csv", bytes: Buffer.alloc(11 * 1024 * 1024, 65) })).rejects.toThrow(/10 MB/);
  });

  it("imports a bank CSV export and flags transfers and duplicate rows", async () => {
    const u = await makeUser();
    const b = await createBudget(u.id, { kind: "PERSONAL", name: "Family", startMonth: "2027-01", start: "blank" });
    const csv = [
      "Date,Description,Amount,Category",
      "01/03/2027,PAYROLL ACME,3000.00,Income",
      "01/05/2027,KROGER #123,-84.12,Groceries",
      "01/05/2027,KROGER #123,-84.12,Groceries",
      "01/06/2027,Transfer to Savings,-500.00,",
    ].join("\n");
    const res = await createImport(u.id, b.id, { name: "checking.csv", bytes: Buffer.from(csv) });
    expect(res.mapping.sheets[0].kind).toBe("transactions");
    const recs = res.preview.records;
    expect(recs.filter((r) => r.disposition === "duplicate")).toHaveLength(1);
    expect(recs.find((r) => r.type === "actual" && r.description.startsWith("Transfer"))).toMatchObject({ transfer: true });
    await commitImport(u.id, b.id, res.batch.id);
    const data = await loadBudget(u.id, b.id);
    expect(data.transactions).toHaveLength(3);
    const s = summarizeMonth(data.lines, data.transactions, "2027-01", "2027-01-31");
    expect(s.unclassifiedOut).toBe(8412); // the transfer isn't spending
  });
});
