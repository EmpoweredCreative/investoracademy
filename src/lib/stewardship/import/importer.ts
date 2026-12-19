/**
 * Import batches: upload → preview (mapping editable) → commit → optional rollback.
 * The original file is stored with the batch so it can be re-read after mapping
 * changes and traced back from any record. Commits are idempotent: record ids derive
 * from the file hash and cell reference, so importing the same file twice adds nothing.
 */
import { createHash } from "node:crypto";
import { parse as parseCsv } from "csv-parse/sync";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { dbDate, fromDbDate, todayIn, ymOf } from "../months";
import { ownedBudget, snapshot, StewardshipError } from "../service";
import { buildPreview, detectMapping, fingerprint, mappingSchema, type Mapping, type PreviewPlan } from "./analyze";
import { readWorkbook, WorkbookError, type Sheet } from "./xlsx";

const MAX_FILE = 10 * 1024 * 1024;

export function readFileToSheets(name: string, bytes: Buffer): { sheets: Sheet[]; kind: "workbook" | "csv"; notes: string[] } {
  const lower = name.toLowerCase();
  const notes: string[] = [];
  if (bytes.length > MAX_FILE) throw new StewardshipError("Files can be up to 10 MB.");
  if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) {
    if (bytes.subarray(0, 2).toString("latin1") !== "PK") throw new StewardshipError("This file isn't a valid .xlsx workbook.");
    try {
      const wb = readWorkbook(bytes);
      if (wb.hasMacros) notes.push("This workbook contains macros. They were not run; only saved values were read.");
      if (wb.hasExternalLinks) notes.push("This workbook links to other files. Those links were not followed.");
      return { sheets: wb.sheets, kind: "workbook", notes };
    } catch (e) {
      if (e instanceof WorkbookError) throw new StewardshipError(e.message);
      throw e;
    }
  }
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
    const text = bytes.toString("utf8").replace(/^\uFEFF/, "");
    if (/\u0000/.test(text.slice(0, 2000))) throw new StewardshipError("This CSV looks like a binary file.");
    let rows: string[][];
    try {
      rows = parseCsv(text, { relax_column_count: true, skip_empty_lines: false, bom: true, to: 20_001 }) as string[][];
    } catch {
      throw new StewardshipError("This CSV couldn't be read. Check that it's comma-separated.");
    }
    return {
      sheets: [{ name: name.replace(/\.[^.]+$/, "").slice(0, 60) || "CSV", rows: rows.map((r) => r.map((v) => ({ value: v === "" ? null : v, formula: false }))), truncated: rows.length > 20_000 }],
      kind: "csv",
      notes,
    };
  }
  if (lower.endsWith(".xls")) throw new StewardshipError("Older .xls files aren't supported. Save it as .xlsx or CSV and try again.");
  throw new StewardshipError("Upload an Excel workbook (.xlsx) or a CSV file.");
}

async function existingFingerprints(budgetId: string, excludeBatch?: string) {
  const rows = await prisma.budgetTransaction.findMany({
    where: { budgetId, ...(excludeBatch ? { OR: [{ importBatchId: null }, { importBatchId: { not: excludeBatch } }] } : {}) },
    select: { date: true, amount: true, description: true },
  });
  return new Set(rows.map((r) => fingerprint(fromDbDate(r.date)!, Number(r.amount), r.description)));
}

export async function createImport(userId: string, budgetId: string, file: { name: string; bytes: Buffer }) {
  const budget = await ownedBudget(userId, budgetId);
  const { sheets, kind, notes } = readFileToSheets(file.name, file.bytes);
  const fileHash = createHash("sha256").update(file.bytes).digest("hex");
  const year = Number(ymOf(budget.startMonth).slice(0, 4));
  const mapping = detectMapping(sheets, year);
  const already = await prisma.budgetImportBatch.findFirst({ where: { budgetId, fileHash, status: "committed" }, select: { id: true, createdAt: true } });
  const batch = await prisma.budgetImportBatch.create({
    data: {
      budgetId,
      kind,
      fileName: file.name.slice(0, 120),
      fileHash,
      size: file.bytes.length,
      file: new Uint8Array(file.bytes),
      mapping: mapping as unknown as Prisma.InputJsonValue,
      summary: { notes, alreadyImported: already ? already.createdAt.toISOString() : null } as Prisma.InputJsonValue,
    },
  });
  return previewImport(userId, budgetId, batch.id);
}

async function ownedBatch(userId: string, budgetId: string, batchId: string) {
  await ownedBudget(userId, budgetId);
  const batch = await prisma.budgetImportBatch.findFirst({ where: { id: batchId, budgetId } });
  if (!batch) throw new StewardshipError("Import not found", 404, "NOT_FOUND");
  return batch;
}

export async function previewImport(userId: string, budgetId: string, batchId: string, newMapping?: unknown) {
  const batch = await ownedBatch(userId, budgetId, batchId);
  const { sheets } = readFileToSheets(batch.fileName, Buffer.from(batch.file));
  let mapping = batch.mapping as unknown as Mapping;
  if (newMapping !== undefined) {
    if (batch.status !== "preview") throw new StewardshipError("This import was already committed. Roll it back to change the mapping.");
    mapping = mappingSchema.parse(newMapping);
    await prisma.budgetImportBatch.update({ where: { id: batchId }, data: { mapping: mapping as unknown as Prisma.InputJsonValue } });
  }
  const preview = buildPreview(sheets, mapping, await existingFingerprints(budgetId, batchId));
  const summary = (batch.summary ?? {}) as { notes?: string[]; alreadyImported?: string | null };
  return {
    batch: { id: batch.id, fileName: batch.fileName, kind: batch.kind, status: batch.status, createdAt: batch.createdAt.toISOString() },
    mapping,
    sheets: sheets.map((s) => ({
      name: s.name,
      rowCount: s.rows.length,
      // A peek for the mapping editor (first 12 rows, 14 columns).
      sample: s.rows.slice(0, 12).map((r) => r.slice(0, 14).map((c) => (c?.value == null ? "" : String(c.value)))),
    })),
    preview,
    notes: summary.notes ?? [],
    alreadyImported: summary.alreadyImported ?? null,
  };
}

/** Most common amount across months becomes the line amount; other months become overrides. */
function planFromMonths(months: Record<string, number>) {
  const entries = Object.entries(months).sort(([a], [b]) => (a < b ? -1 : 1));
  if (!entries.length) return { amount: null as number | null, overrides: [] as [string, number][], from: null as string | null };
  const freq = new Map<number, number>();
  for (const [, v] of entries) freq.set(v, (freq.get(v) ?? 0) + 1);
  const amount = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  return { amount, overrides: entries.filter(([, v]) => v !== amount), from: entries[0][0] };
}

/**
 * Commit accepted records. Plan rows create lines or set amounts on matching lines,
 * except lines the user edited by hand (their values win; the import value is kept as
 * evidence). Actuals are upserted by stable ids, so re-importing adds no duplicates.
 */
export async function commitImport(userId: string, budgetId: string, batchId: string) {
  const batch = await ownedBatch(userId, budgetId, batchId);
  if (batch.status === "committed") throw new StewardshipError("This import was already committed.");
  if (batch.status === "rolled_back") throw new StewardshipError("This import was rolled back. Upload the file again to re-import it.");
  const budget = await ownedBudget(userId, budgetId);
  const { sheets } = readFileToSheets(batch.fileName, Buffer.from(batch.file));
  const mapping = batch.mapping as unknown as Mapping;
  const preview = buildPreview(sheets, mapping, await existingFingerprints(budgetId, batchId));
  await snapshot(budgetId, "before-import");

  const lines = await prisma.budgetLine.findMany({ where: { budgetId, deletedAt: null } });
  const byName = new Map(lines.map((l) => [`${l.group}|${l.name.toLowerCase()}`, l]));
  const changedLines: { lineId: string; before: string | null; created: boolean }[] = [];
  const lineFor = new Map<string, string>();
  const startYm = ymOf(budget.startMonth);
  let createdLines = 0;
  let protectedLines = 0;
  let order = lines.length;

  for (const r of preview.records) {
    if (r.type !== "plan" || r.disposition !== "accepted" || !r.group) continue;
    const p = r as PreviewPlan;
    const { amount, overrides, from } = planFromMonths(p.months);
    const key = `${p.group}|${p.name.toLowerCase()}`;
    const sourceRef = `import:${batch.id}:${p.ref}`;
    const existing = byName.get(key);
    if (existing) {
      lineFor.set(key, existing.id);
      if (existing.userEdited || existing.locked) {
        protectedLines++;
        await prisma.budgetLine.update({ where: { id: existing.id }, data: { historicalAvg: existing.historicalAvg, suggestionReason: existing.suggestionReason ?? `Spreadsheet "${batch.fileName}" plans ${amount == null ? "no amount" : (amount / 100).toFixed(2)}.` } });
        continue;
      }
      changedLines.push({ lineId: existing.id, before: existing.amount == null ? null : String(existing.amount), created: false });
      await prisma.budgetLine.update({ where: { id: existing.id }, data: { amount: amount == null ? null : BigInt(amount), sourceRef } });
      for (const [m, v] of overrides) {
        await prisma.budgetLineOverride.upsert({
          where: { lineId_month: { lineId: existing.id, month: dbDate(`${m}-01`) } },
          create: { lineId: existing.id, month: dbDate(`${m}-01`), amount: BigInt(v), note: "From spreadsheet" },
          update: { amount: BigInt(v) },
        });
      }
    } else {
      const created = await prisma.budgetLine.create({
        data: {
          budgetId,
          group: p.group!,
          name: p.name.slice(0, 80),
          amount: amount == null ? null : BigInt(amount),
          effectiveFrom: dbDate(`${from && from < startYm ? startYm : from ?? startYm}-01`),
          sortOrder: order++,
          sourceRef,
          overrides: { create: overrides.map(([m, v]) => ({ month: dbDate(`${m}-01`), amount: BigInt(v), note: "From spreadsheet" })) },
        },
      });
      byName.set(key, created);
      lineFor.set(key, created.id);
      changedLines.push({ lineId: created.id, before: null, created: true });
      createdLines++;
    }
  }

  let txns = 0;
  for (const r of preview.records) {
    if (r.type !== "actual" || r.disposition !== "accepted") continue;
    const lineId = r.group && r.category ? lineFor.get(`${r.group}|${r.category.toLowerCase()}`) ?? byName.get(`${r.group}|${r.category.toLowerCase()}`)?.id ?? null : null;
    const externalId = `${batch.fileHash.slice(0, 16)}:${r.ref}`;
    await prisma.budgetTransaction.upsert({
      where: { budgetId_source_externalId: { budgetId, source: "import", externalId } },
      create: {
        budgetId,
        source: "import",
        externalId,
        importBatchId: batch.id,
        sourceAccount: batch.fileName.slice(0, 80),
        date: dbDate(r.date),
        amount: BigInt(r.amount),
        description: r.description.slice(0, 200),
        lineId,
        isTransfer: r.transfer,
      },
      update: {},
    });
    txns++;
  }

  // Unresolved rows stay recoverable: one review item each, outside totals.
  let review = 0;
  for (const r of preview.records) {
    if (r.disposition !== "unresolved") continue;
    review++;
    await prisma.budgetReviewItem.upsert({
      where: { budgetId_sourceRef: { budgetId, sourceRef: `import:${batch.fileHash.slice(0, 16)}:${r.ref}` } },
      create: {
        budgetId,
        kind: "import",
        sourceRef: `import:${batch.fileHash.slice(0, 16)}:${r.ref}`,
        title: `${batch.fileName} ${r.ref}: ${r.type === "plan" ? r.name : r.description}`,
        original: r as unknown as Prisma.InputJsonValue,
        proposed: { reason: r.reason, batchId: batch.id } as Prisma.InputJsonValue,
      },
      update: {},
    });
  }

  await prisma.budgetImportBatch.update({
    where: { id: batchId },
    data: {
      status: "committed",
      committedAt: new Date(),
      summary: {
        ...((batch.summary as object) ?? {}),
        counts: preview.counts,
        createdLines,
        protectedLines,
        transactions: txns,
        review,
        changedLines,
      } as Prisma.InputJsonValue,
    },
  });
  await prisma.budget.update({ where: { id: budgetId }, data: { revision: { increment: 1 } } });
  return { createdLines, protectedLines, transactions: txns, review, counts: preview.counts };
}

/**
 * Roll a batch back. Its transactions go, except ones you've since annotated or
 * reclassified; lines it created go unless edited; lines it changed get their previous
 * amount back unless edited after the import.
 */
export async function rollbackImport(userId: string, budgetId: string, batchId: string) {
  const batch = await ownedBatch(userId, budgetId, batchId);
  if (batch.status !== "committed") throw new StewardshipError("Only committed imports can be rolled back.");
  const summary = (batch.summary ?? {}) as { changedLines?: { lineId: string; before: string | null; created: boolean }[] };
  const kept = await prisma.budgetTransaction.count({ where: { importBatchId: batchId, OR: [{ userEditedAt: { not: null } }, { note: { not: null } }] } });
  const removed = await prisma.budgetTransaction.deleteMany({ where: { importBatchId: batchId, userEditedAt: null, note: null } });
  await prisma.budgetTransaction.updateMany({ where: { importBatchId: batchId }, data: { importBatchId: null } });
  let linesKept = 0;
  for (const c of summary.changedLines ?? []) {
    const line = await prisma.budgetLine.findFirst({ where: { id: c.lineId, budgetId } });
    if (!line) continue;
    if (line.userEdited) {
      linesKept++;
      continue;
    }
    if (c.created) await prisma.budgetLine.update({ where: { id: line.id }, data: { deletedAt: new Date() } });
    else await prisma.budgetLine.update({ where: { id: line.id }, data: { amount: c.before == null ? null : BigInt(c.before) } });
    await prisma.budgetLineOverride.deleteMany({ where: { lineId: line.id, note: "From spreadsheet" } });
  }
  await prisma.budgetReviewItem.updateMany({
    where: { budgetId, kind: "import", status: "open", sourceRef: { startsWith: `import:${batch.fileHash.slice(0, 16)}:` } },
    data: { status: "dismissed", resolvedAt: new Date() },
  });
  await prisma.budgetImportBatch.update({ where: { id: batchId }, data: { status: "rolled_back", rolledBackAt: new Date() } });
  await prisma.budget.update({ where: { id: budgetId }, data: { revision: { increment: 1 } } });
  return { removedTransactions: removed.count, keptTransactions: kept, keptLines: linesKept };
}

export async function listImports(userId: string, budgetId: string) {
  await ownedBudget(userId, budgetId);
  const rows = await prisma.budgetImportBatch.findMany({
    where: { budgetId },
    orderBy: { createdAt: "desc" },
    select: { id: true, fileName: true, kind: true, status: true, createdAt: true, committedAt: true, summary: true },
  });
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), committedAt: r.committedAt?.toISOString() ?? null }));
}

export { todayIn };
