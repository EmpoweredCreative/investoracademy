/**
 * A minimal, read-only .xlsx reader. An .xlsx file is a zip of XML parts; we read the
 * workbook, shared strings and worksheets, and nothing else. Macros (vbaProject.bin),
 * external links and embedded objects are never opened, and formulas are never
 * evaluated: a formula cell yields its cached result, flagged as such, or nothing.
 * Strict limits guard against oversized or malicious archives.
 */
import { inflateRawSync } from "node:zlib";

export class WorkbookError extends Error {}

const LIMITS = {
  maxFile: 10 * 1024 * 1024,
  maxPart: 40 * 1024 * 1024,
  maxTotal: 120 * 1024 * 1024,
  maxEntries: 2000,
  maxSheets: 30,
  maxRows: 20_000,
  maxCols: 200,
};

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

function readZip(buf: Buffer): Map<string, ZipEntry> {
  if (buf.length > LIMITS.maxFile) throw new WorkbookError("This file is larger than 10 MB.");
  // End of central directory: search the last 64 KB.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new WorkbookError("This doesn't look like an Excel workbook (.xlsx).");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > LIMITS.maxEntries) throw new WorkbookError("This workbook has too many parts to read safely.");
  const entries = new Map<string, ZipEntry>();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new WorkbookError("The workbook archive is damaged.");
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    total += size;
    if (size > LIMITS.maxPart || total > LIMITS.maxTotal) throw new WorkbookError("This workbook expands to more data than can be read safely.");
    entries.set(name, { name, method, compressedSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readEntry(buf: Buffer, e: ZipEntry): string {
  if (buf.readUInt32LE(e.offset) !== 0x04034b50) throw new WorkbookError("The workbook archive is damaged.");
  const nameLen = buf.readUInt16LE(e.offset + 26);
  const extraLen = buf.readUInt16LE(e.offset + 28);
  const start = e.offset + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + e.compressedSize);
  let out: Buffer;
  if (e.method === 0) out = raw;
  else if (e.method === 8) out = inflateRawSync(raw, { maxOutputLength: LIMITS.maxPart });
  else throw new WorkbookError("This workbook uses a compression method that isn't supported.");
  if (out.length > LIMITS.maxPart) throw new WorkbookError("A sheet in this workbook is too large to read.");
  return out.toString("utf8");
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : null;
};

export interface Cell {
  /** Display value: text, a number, or an ISO date. */
  value: string | number | null;
  /** The cell holds a formula; value is the cached result from the last save, if any. */
  formula: boolean;
  /** A formula cell with no cached result (the value is unknown, not zero). */
  missingResult?: boolean;
  isDate?: boolean;
}

export interface Sheet {
  name: string;
  /** rows[r][c], 0-based; sparse rows are filled with empty cells. */
  rows: Cell[][];
  truncated: boolean;
}

const colIndex = (ref: string) => {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};
const rowIndex = (ref: string) => Number(/\d+$/.exec(ref)?.[0] ?? 1) - 1;

/** Excel serial date → YYYY-MM-DD (1900 date system). */
export function excelDate(serial: number): string {
  const ms = Math.round((serial - 25569) * 86_400_000);
  return new Date(ms).toISOString().slice(0, 10);
}

const DATE_FORMAT_IDS = new Set([14, 15, 16, 17, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

export function readWorkbook(buf: Buffer): { sheets: Sheet[]; hasMacros: boolean; hasExternalLinks: boolean } {
  const zip = readZip(buf);
  const hasMacros = [...zip.keys()].some((n) => /vbaProject\.bin$/i.test(n));
  const hasExternalLinks = [...zip.keys()].some((n) => n.startsWith("xl/externalLinks/"));
  const get = (name: string) => {
    const e = zip.get(name);
    return e ? readEntry(buf, e) : null;
  };
  const workbook = get("xl/workbook.xml");
  if (!workbook) throw new WorkbookError("This doesn't look like an Excel workbook (.xlsx).");
  const rels = get("xl/_rels/workbook.xml.rels") ?? "";
  const relTarget = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    const target = attr(m[0], "Target");
    if (id && target) relTarget.set(id, target.replace(/^\/?xl\//, "").replace(/^\//, ""));
  }

  const shared: string[] = [];
  const sst = get("xl/sharedStrings.xml");
  if (sst) {
    for (const si of sst.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      const text = [...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decode(t[1])).join("");
      shared.push(text);
    }
  }

  // Which cell styles are dates.
  const dateStyles = new Set<number>();
  const styles = get("xl/styles.xml");
  if (styles) {
    const custom = new Map<number, string>();
    for (const m of styles.matchAll(/<numFmt\b[^>]*>/g)) custom.set(Number(attr(m[0], "numFmtId")), attr(m[0], "formatCode") ?? "");
    const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? "";
    [...xfs.matchAll(/<xf\b[^>]*\/?>/g)].forEach((m, i) => {
      const id = Number(attr(m[0], "numFmtId") ?? 0);
      const code = custom.get(id) ?? "";
      if (DATE_FORMAT_IDS.has(id) || (/[dmy]/i.test(code) && !/[#0]/.test(code.replace(/"[^"]*"/g, "")))) dateStyles.add(i);
    });
  }

  const sheets: Sheet[] = [];
  const sheetTags = [...workbook.matchAll(/<sheet\b[^>]*\/?>/g)].slice(0, LIMITS.maxSheets);
  for (const m of sheetTags) {
    const name = attr(m[0], "name") ?? "Sheet";
    const rid = attr(m[0], "r:id");
    const state = attr(m[0], "state");
    if (state === "hidden" || state === "veryHidden") continue;
    const target = rid ? relTarget.get(rid) : null;
    const xml = target ? get(`xl/${target}`) : null;
    if (!xml) continue;
    const rows: Cell[][] = [];
    let truncated = false;
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
      const r = rowIndex(attr(row[0], "r") ?? `A${rows.length + 1}`);
      if (r >= LIMITS.maxRows) {
        truncated = true;
        break;
      }
      for (const c of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const tag = `<c${c[1]}>`;
        const ref = attr(tag, "r") ?? "A1";
        const col = colIndex(ref);
        if (col >= LIMITS.maxCols) continue;
        const type = attr(tag, "t");
        const style = Number(attr(tag, "s") ?? -1);
        const inner = c[2] ?? "";
        const formula = /<f\b/.test(inner);
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        let value: string | number | null = null;
        let isDate = false;
        if (type === "s" && v != null) value = shared[Number(v)] ?? "";
        else if (type === "inlineStr") value = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decode(t[1])).join("");
        else if (type === "str") value = v != null ? decode(v) : null;
        else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
        else if (type === "e") value = null;
        else if (v != null && v !== "") {
          const n = Number(v);
          if (Number.isFinite(n) && dateStyles.has(style) && n > 0 && n < 2_958_466) {
            value = excelDate(n);
            isDate = true;
          } else value = Number.isFinite(n) ? n : decode(v);
        }
        while (rows.length <= r) rows.push([]);
        const cells = rows[r];
        while (cells.length < col) cells.push({ value: null, formula: false });
        cells[col] = { value, formula, missingResult: formula && v == null ? true : undefined, isDate: isDate || undefined };
      }
    }
    sheets.push({ name, rows, truncated });
  }
  return { sheets, hasMacros, hasExternalLinks };
}
