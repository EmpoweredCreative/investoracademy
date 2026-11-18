import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { sniffImageType } from "../images";
import { tradeKeyOf, tradeKeyWhere } from "../tradeKey";
import { journalNoteSchema } from "@/lib/validations";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

describe("sniffImageType", () => {
  it("knows each accepted image by its first bytes", () => {
    expect(sniffImageType(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageType(bytes([0x89], "PNG", [13, 10, 26, 10]))).toBe("image/png");
    expect(sniffImageType(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageType(bytes("GIF89a"))).toBe("image/gif");
  });

  it("refuses anything else, whatever it's called", () => {
    expect(sniffImageType(bytes("%PDF-1.7"))).toBeNull();
    expect(sniffImageType(bytes("<svg xmlns"))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });
});

describe("trade keys", () => {
  it("gives a multi-leg trade's legs one key, and a single trade its own id", () => {
    expect(tradeKeyOf({ id: "leg1", strategyInstance: { strategyGroupId: "grp" } })).toBe("grp");
    expect(tradeKeyOf({ id: "leg2", strategyInstance: { strategyGroupId: "grp" } })).toBe("grp");
    expect(tradeKeyOf({ id: "solo", strategyInstance: { strategyGroupId: null } })).toBe("solo");
    expect(tradeKeyOf({ id: "stock", strategyInstance: null })).toBe("stock");
  });

  it("finds a trade's legs by either kind of key", () => {
    expect(tradeKeyWhere("grp")).toEqual({ OR: [{ id: "grp" }, { strategyInstance: { is: { strategyGroupId: "grp" } } }] });
  });
});

describe("journalNoteSchema", () => {
  it("defaults the kind, trims the body and rejects empty or oversized notes", () => {
    expect(journalNoteSchema.parse({ tradeKey: "k", body: "  Rolled the put  " })).toMatchObject({ kind: "NOTE", body: "Rolled the put" });
    expect(() => journalNoteSchema.parse({ tradeKey: "k", body: "   " })).toThrow();
    expect(() => journalNoteSchema.parse({ tradeKey: "k", body: "x".repeat(10_001) })).toThrow();
    expect(() => journalNoteSchema.parse({ tradeKey: "k", body: "ok", kind: "RANT" })).toThrow();
  });
});
