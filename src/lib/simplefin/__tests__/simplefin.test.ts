import { describe, expect, it } from "vitest";
import { proposeLinks, owedOn, isLiability } from "../match";
import { decodeSetupToken, institutionOf, reportedErrors, SimplefinError } from "../client";

const b64 = (s: string) => Buffer.from(s).toString("base64");

describe("decodeSetupToken", () => {
  it("accepts a SimpleFIN claim URL", () => {
    expect(decodeSetupToken(b64("https://beta-bridge.simplefin.org/simplefin/claim/ABC123")).hostname).toBe("beta-bridge.simplefin.org");
  });
  it("rejects tokens pointing anywhere else", () => {
    expect(() => decodeSetupToken(b64("https://evil.example.com/claim/x"))).toThrow(SimplefinError);
    expect(() => decodeSetupToken(b64("https://simplefin.org.evil.com/claim/x"))).toThrow(SimplefinError);
    expect(() => decodeSetupToken(b64("http://beta-bridge.simplefin.org/claim/x"))).toThrow(SimplefinError);
  });
  it("rejects garbage", () => {
    expect(() => decodeSetupToken("not a token!")).toThrow(SimplefinError);
  });
});

describe("institutionOf / reportedErrors", () => {
  it("reads v1 org and v2 connections", () => {
    const set = { accounts: [], connections: [{ conn_id: "c1", org_name: "Truist" }] };
    expect(institutionOf({ id: "a", name: "x", balance: "0", "balance-date": 0, org: { name: "Wells Fargo" } }, set)).toBe("Wells Fargo");
    expect(institutionOf({ id: "a", name: "x", balance: "0", "balance-date": 0, conn_id: "c1" }, set)).toBe("Truist");
  });
  it("prefers errlist and de-duplicates", () => {
    expect(reportedErrors({ accounts: [], errlist: [{ code: "con.auth", msg: "Sign in to Truist again" }, { code: "con.auth", msg: "Sign in to Truist again" }], errors: ["old"] })).toEqual([
      "Sign in to Truist again",
    ]);
  });
});

describe("proposeLinks", () => {
  const debts = [
    { id: "auto", lender: "New Cumberland Federal Credit Union", type: "AUTO", balance: 18042 },
    { id: "mort", lender: "New American Funding", type: "MORTGAGE", balance: 125513 },
    { id: "heloc", lender: "Members 1st Federal Credit Union", type: "HELOC", balance: 56837 },
    { id: "van", lender: "Van", type: "AUTO", balance: 46327 },
    { id: "card", lender: "Wells Fargo", type: "CREDIT_CARD", balance: 1796 },
  ];
  const accounts = [
    { id: "a1", institution: "New Cumberland Federal Credit Union", name: "Auto Loan", balance: -18010.5 },
    { id: "a2", institution: "New American Funding", name: "Mortgage ...4411", balance: 125480 }, // positive: still owed
    { id: "a3", institution: "Members 1st FCU (PA)", name: "Home Equity Line", balance: -56800 },
    { id: "a3s", institution: "Members 1st FCU (PA)", name: "Savings", balance: 2500 },
    { id: "a4", institution: "Truist", name: "Consumer Loan", balance: -46100 },
    { id: "a5", institution: "Wells Fargo", name: "Active Cash Visa", balance: -1702.11 },
    { id: "a6", institution: "Wells Fargo", name: "Everyday Checking", balance: 4200 },
  ];

  it("links every debt to the right account", () => {
    const links = proposeLinks(debts, accounts);
    expect(Object.fromEntries(links)).toEqual({ a1: "auto", a2: "mort", a3: "heloc", a4: "van", a5: "card" });
  });

  it("leaves a toss-up unlinked", () => {
    const links = proposeLinks(
      [{ id: "d", lender: "Truist", type: "PERSONAL", balance: 5000 }],
      [
        { id: "x", institution: "Truist", name: "Loan 1", balance: -5000 },
        { id: "y", institution: "Truist", name: "Loan 2", balance: -5050 },
      ]
    );
    expect(links.size).toBe(0);
  });

  it("doesn't balance-match when two debts are equally close", () => {
    const links = proposeLinks(
      [
        { id: "d1", lender: "Car", type: "AUTO", balance: 10000 },
        { id: "d2", lender: "Boat", type: "OTHER", balance: 10100 },
      ],
      [{ id: "x", institution: "Truist", name: "Loan", balance: -10050 }]
    );
    expect(links.size).toBe(0);
  });
});

describe("owedOn / isLiability", () => {
  it("treats either sign as owed", () => {
    expect(owedOn(-1234.567)).toBe(1234.57);
    expect(owedOn(99.5)).toBe(99.5);
  });
  it("skips cash accounts", () => {
    expect(isLiability({ id: "c", institution: "WF", name: "Everyday Checking", balance: 100 })).toBe(false);
    expect(isLiability({ id: "m", institution: "NAF", name: "Mortgage", balance: 100 })).toBe(true);
  });
});
