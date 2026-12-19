/**
 * Turn a workbook or CSV into a preview of budget records, through a mapping the
 * user can change. Nothing here writes to the database. Every record keeps its
 * provenance (sheet, row, column) and a disposition with a plain reason.
 */
import { z } from "zod";
import { parseMinor, type Minor } from "../money";
import type { LineGroup } from "../plan";
import type { Cell, Sheet } from "./xlsx";

export type Layer = "planned" | "actual";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Jan", "January 2027", "Jan-27", "2027-01", "1/2027", or a date cell → YYYY-MM (year from context if missing). */
export function parseMonthHeader(raw: string | number | null, defaultYear: number): string | null {
  if (raw == null) return null;
  const s = String(raw).trim().toLowerCase();
  let m = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(s);
  if (m) return `${m[1]}-${m[2]}`;
  m = /^(\d{1,2})\/(\d{4})$/.exec(s);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12) return `${m[2]}-${m[1].padStart(2, "0")}`;
  m = /^([a-z]{3,9})\.?(?:[\s\-'’]*(\d{2,4}))?(?:\s+(?:plan(?:ned)?|budget(?:ed)?|actual|target|forecast|spent))?$/.exec(s);
  if (m) {
    const idx = MONTHS.indexOf(m[1].slice(0, 3));
    if (idx < 0 || (m[1].length > 3 && !"january february march april may june july august september october november december".includes(m[1]))) return null;
    let year = defaultYear;
    if (m[2]) year = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
    return `${year}-${String(idx + 1).padStart(2, "0")}`;
  }
  return null;
}

const layerOf = (header: string): Layer | null => {
  const h = header.toLowerCase();
  if (/\b(actual|spent|real|paid|received)\b/.test(h)) return "actual";
  if (/\b(plan|planned|budget|budgeted|target|goal)\b/.test(h)) return "planned";
  return null;
};

const SECTION: [RegExp, LineGroup][] = [
  [/\b(income|revenue|earnings|inflows?|sales)\b/i, "INCOME"],
  [/\b(debts?|loans?|debt service|credit cards?)\b/i, "DEBT_SERVICE"],
  [/\b(savings?|investing|investments?|reserves?|allocations?|retirement|goals?)\b/i, "ALLOCATION"],
  [/\b(expenses?|bills|spending|costs|outflows?|operating|overhead|living)\b/i, "EXPENSE"],
];
const KEYWORD: [RegExp, LineGroup][] = [
  [/\b(salary|paycheck|wages?|revenue|income|bonus|dividends?|interest earned|retainer|sales)\b/i, "INCOME"],
  [/\b(mortgage|loan|card payment|student loan|car payment|auto loan|line of credit)\b/i, "DEBT_SERVICE"],
  [/\b(savings|401k|ira|roth|brokerage|investing|emergency fund|reserve)\b/i, "ALLOCATION"],
  [/\b(rent|utilities|groceries|insurance|phone|internet|gas|fuel|dining|subscriptions?|software|payroll|contractors?|marketing|advertising|childcare|tuition|medical|giving|tithe)\b/i, "EXPENSE"],
];
const TOTAL = /^\s*(grand\s+)?(sub)?total\b|\btotals?\s*$|^\s*(net|sum|balance|surplus|deficit|remaining|left over|difference)\b/i;
const TRANSFER = /\b(transfer|xfer|to savings|from savings|internal|move money)\b/i;

export const sheetMappingSchema = z.object({
  sheet: z.string(),
  kind: z.enum(["monthly", "transactions", "list", "skip"]),
  headerRow: z.number().int().min(0),
  labelCol: z.number().int().min(0).optional(),
  monthCols: z.array(z.object({ col: z.number().int().min(0), month: z.string().regex(/^\d{4}-\d{2}$/), layer: z.enum(["planned", "actual"]) })).optional(),
  amountCol: z.number().int().min(0).optional(),
  debitCol: z.number().int().min(0).optional(),
  creditCol: z.number().int().min(0).optional(),
  dateCol: z.number().int().min(0).optional(),
  descCol: z.number().int().min(0).optional(),
  categoryCol: z.number().int().min(0).optional(),
  groupCol: z.number().int().min(0).optional(),
  /** Spreadsheet stores spending as negative numbers. */
  negativeIsSpending: z.boolean().optional(),
  rowOverrides: z
    .record(z.string(), z.object({ skip: z.boolean().optional(), group: z.enum(["INCOME", "EXPENSE", "DEBT_SERVICE", "ALLOCATION"]).optional(), transfer: z.boolean().optional(), name: z.string().max(80).optional() }))
    .optional(),
});
export type SheetMapping = z.infer<typeof sheetMappingSchema>;
export const mappingSchema = z.object({ sheets: z.array(sheetMappingSchema).max(30), period: z.object({ from: z.string(), to: z.string() }).optional() });
export type Mapping = z.infer<typeof mappingSchema>;

const text = (c: Cell | undefined) => (c?.value == null ? "" : String(c.value).trim());
const isNumeric = (c: Cell | undefined) => typeof c?.value === "number" || (typeof c?.value === "string" && parseMinor(c.value) != null && /\d/.test(c.value));

/** Guess a mapping for each sheet. The user can change every choice before importing. */
export function detectMapping(sheets: Sheet[], defaultYear: number): Mapping {
  const out: SheetMapping[] = [];
  for (const sheet of sheets) {
    const rows = sheet.rows;
    let best: SheetMapping = { sheet: sheet.name, kind: "skip", headerRow: 0 };
    for (let r = 0; r < Math.min(rows.length, 15); r++) {
      const headers = rows[r].map(text);
      if (headers.filter(Boolean).length < 2) continue;
      const months = headers
        .map((h, col) => ({ col, month: parseMonthHeader(rows[r][col]?.isDate ? String(rows[r][col].value).slice(0, 7) : h, defaultYear), layer: layerOf(h) }))
        .filter((x) => x.month);
      if (months.length >= 2) {
        // Wide monthly table. A section header above (e.g. "Actual") sets the layer for unlabeled columns.
        const above = r > 0 ? rows[r - 1].map(text).join(" ") : "";
        const defaultLayer: Layer = layerOf(above) ?? "planned";
        best = {
          sheet: sheet.name,
          kind: "monthly",
          headerRow: r,
          labelCol: headers.findIndex((h, i) => h && !months.some((m) => m.col === i)),
          monthCols: months.map((m) => ({ col: m.col, month: m.month!, layer: m.layer ?? defaultLayer })),
        };
        break;
      }
      const find = (re: RegExp) => headers.findIndex((h) => re.test(h));
      const dateCol = find(/^(posted\s*)?date|^posted|transaction date/i);
      const amountCol = find(/^amount|^value|^net$/i);
      const debitCol = find(/debit|withdrawal|money out|outflow/i);
      const creditCol = find(/credit|deposit|money in|inflow/i);
      const descCol = find(/desc|memo|payee|merchant|name|details|narrative/i);
      const categoryCol = find(/category|type|class/i);
      if (dateCol >= 0 && (amountCol >= 0 || (debitCol >= 0 && creditCol >= 0))) {
        best = {
          sheet: sheet.name,
          kind: "transactions",
          headerRow: r,
          dateCol,
          ...(amountCol >= 0 ? { amountCol } : { debitCol, creditCol }),
          descCol: descCol >= 0 ? descCol : undefined,
          categoryCol: categoryCol >= 0 ? categoryCol : undefined,
        };
        break;
      }
      if (amountCol >= 0 || find(/budget|planned|monthly/i) >= 0) {
        const amt = amountCol >= 0 ? amountCol : find(/budget|planned|monthly/i);
        const label = headers.findIndex((h, i) => i !== amt && /category|item|name|line|description|expense/i.test(h));
        best = {
          sheet: sheet.name,
          kind: "list",
          headerRow: r,
          labelCol: label >= 0 ? label : 0,
          amountCol: amt,
          groupCol: find(/^type$|^group$|income\s*\/\s*expense/i) >= 0 ? find(/^type$|^group$|income\s*\/\s*expense/i) : undefined,
        };
        break;
      }
    }
    // Spending stored as negatives?
    if (best.kind === "monthly" && best.monthCols?.length) {
      let neg = 0;
      let pos = 0;
      for (const row of rows.slice(best.headerRow + 1)) {
        for (const mc of best.monthCols) {
          const v = parseMinor(row[mc.col]?.value);
          if (v == null || v === 0) continue;
          if (v < 0) neg++;
          else pos++;
        }
      }
      best.negativeIsSpending = neg > pos * 0.3 && neg > 2;
    }
    out.push(best);
  }
  return { sheets: out };
}

export type Disposition = "accepted" | "excluded" | "duplicate" | "unresolved";

export interface PreviewPlan {
  type: "plan";
  ref: string;
  sheet: string;
  row: number;
  name: string;
  group: LineGroup | null;
  groupReason: string;
  /** month → planned amount (positive, in the line's direction) */
  months: Record<string, Minor>;
  disposition: Disposition;
  reason: string;
  flags: string[];
}

export interface PreviewActual {
  type: "actual";
  ref: string;
  sheet: string;
  row: number;
  col?: number;
  date: string;
  /** + in, − out */
  amount: Minor;
  description: string;
  category: string | null;
  group: LineGroup | null;
  transfer: boolean;
  disposition: Disposition;
  reason: string;
  flags: string[];
}

export type PreviewRecord = PreviewPlan | PreviewActual;

export interface Preview {
  records: PreviewRecord[];
  counts: Record<Disposition, number>;
  warnings: string[];
}

function groupFor(label: string, section: LineGroup | null, override?: LineGroup, explicit?: string): { group: LineGroup | null; reason: string } {
  if (override) return { group: override, reason: "Chosen by you" };
  if (explicit) {
    for (const [re, g] of SECTION) if (re.test(explicit)) return { group: g, reason: `Type column says "${explicit}"` };
  }
  if (section) return { group: section, reason: "From the section heading above it" };
  for (const [re, g] of KEYWORD) if (re.test(label)) return { group: g, reason: `The name suggests ${g.toLowerCase().replace("_", " ")}` };
  return { group: null, reason: "Couldn't tell whether this is income, an expense, a debt payment or savings" };
}

/**
 * Build the preview. `existing` holds fingerprints of transactions already in the
 * budget from other sources (date|amount|description) so overlapping data isn't counted twice.
 */
export function buildPreview(sheets: Sheet[], mapping: Mapping, existing: Set<string> = new Set()): Preview {
  const records: PreviewRecord[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const m of mapping.sheets) {
    if (m.kind === "skip") continue;
    const sheet = sheets.find((s) => s.name === m.sheet);
    if (!sheet) {
      warnings.push(`Sheet "${m.sheet}" wasn't found in the file.`);
      continue;
    }
    if (sheet.truncated) warnings.push(`"${sheet.name}" has more than 20,000 rows; only the first 20,000 were read.`);
    let section: LineGroup | null = null;
    for (let r = m.headerRow + 1; r < sheet.rows.length; r++) {
      const row = sheet.rows[r] ?? [];
      const o = m.rowOverrides?.[String(r)] ?? {};
      const ref = `${m.sheet}!${r + 1}`;

      if (m.kind === "monthly" || m.kind === "list") {
        const label = o.name ?? text(row[m.labelCol ?? 0]);
        const cols = m.kind === "monthly" ? m.monthCols ?? [] : [{ col: m.amountCol ?? 1, month: mapping.period?.from ?? "", layer: "planned" as Layer }];
        const values = cols.map((c) => ({ ...c, cell: row[c.col], minor: parseMinor(row[c.col]?.value) }));
        const hasNumbers = values.some((v) => v.minor != null);
        if (!label && !hasNumbers) continue;
        if (!hasNumbers && !values.some((v) => v.cell?.missingResult)) {
          // A heading row: sets the section for the rows below it.
          for (const [re, g] of SECTION) if (re.test(label)) section = g;
          continue;
        }
        const flags: string[] = [];
        if (values.some((v) => v.cell?.missingResult)) flags.push("A formula here has no saved result; open and save the file in Excel, or enter the value.");
        if (values.some((v) => v.cell?.formula && !v.cell?.missingResult)) flags.push("Uses the formula result saved in the file.");
        const isTotal = TOTAL.test(label) || values.some((v) => v.cell?.formula && /sum/i.test(label));
        const g = groupFor(label, section, o.group, m.groupCol != null ? text(row[m.groupCol]) : undefined);
        const signFix = (v: Minor) => (m.negativeIsSpending ? Math.abs(v) : v);
        const planned: Record<string, Minor> = {};
        for (const v of values) if (v.layer === "planned" && v.minor != null && v.month) planned[v.month] = signFix(v.minor);
        let disposition: Disposition = "accepted";
        let reason = "Imported as a budget line";
        if (o.skip) {
          disposition = "excluded";
          reason = "Skipped by you";
        } else if (isTotal) {
          disposition = "excluded";
          reason = "Looks like a total or subtotal; detail rows are counted instead";
        } else if (!g.group) {
          disposition = "unresolved";
          reason = g.reason;
        } else if (flags.some((f) => f.startsWith("A formula"))) {
          disposition = "unresolved";
          reason = "Missing value";
        }
        if (Object.keys(planned).length || m.kind === "list") {
          records.push({ type: "plan", ref, sheet: m.sheet, row: r, name: label || `Row ${r + 1}`, group: g.group, groupReason: g.reason, months: planned, disposition, reason, flags });
        }
        for (const v of values) {
          if (v.layer !== "actual" || v.minor == null || !v.month) continue;
          const signed = g.group === "INCOME" ? signFix(v.minor) : -signFix(v.minor);
          const description = `${label} (${v.month} total)`;
          const fp = fingerprint(`${v.month}-01`, signed, description);
          const dup = disposition === "accepted" && v.minor !== 0 && (existing.has(fp) || seen.has(fp));
          seen.add(fp);
          if (dup) {
            records.push({
              type: "actual",
              ref: `${ref}:${v.col + 1}`,
              sheet: m.sheet,
              row: r,
              col: v.col,
              date: `${v.month}-01`,
              amount: signed,
              description,
              category: label,
              group: g.group,
              transfer: !!o.transfer,
              disposition: "duplicate",
              reason: existing.has(fp) ? "Already in this budget (same month, amount and name)" : "Appears twice in this file (kept once)",
              flags,
            });
            continue;
          }
          records.push({
            type: "actual",
            ref: `${ref}:${v.col + 1}`,
            sheet: m.sheet,
            row: r,
            col: v.col,
            date: `${v.month}-01`,
            amount: signed,
            description: `${label} (${v.month} total)`,
            category: label,
            group: g.group,
            transfer: !!o.transfer,
            disposition: disposition === "accepted" && v.minor === 0 ? "excluded" : disposition,
            reason: disposition === "accepted" && v.minor === 0 ? "Zero for the month" : reason.replace("budget line", "actual"),
            flags,
          });
        }
        continue;
      }

      // Transaction-per-row.
      const dateCell = row[m.dateCol ?? 0];
      let date: string | null = null;
      if (dateCell?.isDate) date = String(dateCell.value);
      else date = parseDate(text(dateCell));
      let amount: Minor | null = null;
      if (m.amountCol != null) amount = parseMinor(row[m.amountCol]?.value);
      else {
        const debit = parseMinor(row[m.debitCol ?? -1]?.value);
        const credit = parseMinor(row[m.creditCol ?? -1]?.value);
        if (debit != null || credit != null) amount = (credit ?? 0) - Math.abs(debit ?? 0);
      }
      const description = o.name ?? (text(row[m.descCol ?? -1]) || "Transaction");
      if (!date && amount == null && !text(row[m.descCol ?? -1])) continue;
      const category = m.categoryCol != null ? text(row[m.categoryCol]) || null : null;
      const flags: string[] = [];
      const transfer = o.transfer ?? TRANSFER.test(`${description} ${category ?? ""}`);
      if (transfer) flags.push("Looks like a transfer between your own accounts");
      let disposition: Disposition = "accepted";
      let reason = "Imported as a transaction";
      if (o.skip) {
        disposition = "excluded";
        reason = "Skipped by you";
      } else if (!date || amount == null) {
        disposition = "unresolved";
        reason = !date ? "The date couldn't be read" : "The amount couldn't be read";
      } else if (TOTAL.test(description)) {
        disposition = "excluded";
        reason = "Looks like a total row";
      } else {
        const fp = fingerprint(date, amount, description);
        if (existing.has(fp)) {
          disposition = "duplicate";
          reason = "Already in this budget from another source";
        } else if (seen.has(fp)) {
          disposition = "duplicate";
          reason = "Appears twice in this file (kept once)";
        }
        seen.add(fp);
      }
      records.push({
        type: "actual",
        ref,
        sheet: m.sheet,
        row: r,
        date: date ?? "",
        amount: amount ?? 0,
        description,
        category,
        group: o.group ?? (category ? groupFor(category, null).group : null),
        transfer,
        disposition,
        reason,
        flags,
      });
    }
  }
  const counts: Record<Disposition, number> = { accepted: 0, excluded: 0, duplicate: 0, unresolved: 0 };
  for (const r of records) counts[r.disposition]++;
  return { records, counts, warnings };
}

export const fingerprint = (date: string, amount: Minor, description: string) =>
  `${date}|${amount}|${description.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24)}`;

/** MM/DD/YYYY, M/D/YY, YYYY-MM-DD, "Jan 5, 2027". */
export function parseDate(s: string): string | null {
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }
  const d = new Date(s);
  // Free-form text parses as local midnight; read it back in local time so no zone shifts the day.
  if (!Number.isNaN(d.getTime()) && /\d{4}/.test(s)) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  return null;
}
