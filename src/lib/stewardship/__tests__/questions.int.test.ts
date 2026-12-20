import { describe, expect, it } from "vitest";
import { splitQuestions, storedQuestions } from "../proposals";
import { activityToSpecs, isAtm } from "../foresight";

const byId = new Map([
  ["p1", { key: "out:hearthstone lending", label: "Hearthstone Lending" }],
  ["p2", { key: "out:hearthstone ln 0000", label: "HEARTHSTONE LN" }],
  ["p3", { key: "out:riverbend cu", label: "Riverbend CU" }],
  ["p4", { key: "out:northpeak card", label: "Northpeak Card" }],
]);

describe("splitQuestions", () => {
  it("asks one question per lender, keeping two spellings of one lender together", () => {
    const qs = splitQuestions([{ question: "What are these loan payments for?", payees: ["p1", "p3", "p2", "p4"], options: ["Mortgage", "HELOC", "Car loan", "Mortgage"] }], byId);
    expect(qs.map((q) => q.question)).toEqual(["What is the Hearthstone Lending payment for?", "What is the Riverbend CU payment for?", "What is the Northpeak Card payment for?"]);
    expect(qs[0].payees.map((p) => p.label)).toEqual(["Hearthstone Lending", "HEARTHSTONE LN"]);
    expect(qs.map((q) => q.id)).toEqual(["q1", "q2", "q3"]);
    expect(qs[0].options).toEqual(["Mortgage", "HELOC", "Car loan"]);
  });

  it("keeps a single-lender question as written and never asks about a payee twice", () => {
    const qs = splitQuestions(
      [
        { question: "Is Riverbend the car loan?", payees: ["p3"], options: ["Yes", "No"] },
        { question: "And these?", payees: ["p3", "p9"], options: ["Yes"] },
      ],
      byId
    );
    expect(qs).toHaveLength(1);
    expect(qs[0].question).toBe("Is Riverbend the car loan?");
  });

  it("splits a lumped question saved before questions were split", () => {
    const saved = [{ id: "q1", question: "What are the Hearthstone, Riverbend and Northpeak payments for?", options: ["Car loan", "Personal loan"], payees: [...byId.values()] }];
    const qs = storedQuestions(saved);
    expect(qs.map((q) => q.payees.length)).toEqual([2, 1, 1]);
    expect(qs[1]).toEqual({ id: "q2", question: "What is the Riverbend CU payment for?", options: ["Car loan", "Personal loan"], payees: [byId.get("p3")] });
    expect(storedQuestions(null)).toEqual([]);
  });

  it("doesn't ask about one-time payments or ATM cash", () => {
    const payees = [
      { id: "p1", key: "out:riverbend cu", label: "Riverbend CU", direction: "out" as const, count: 12, bankText: null },
      { id: "p2", key: "out:northpeak card", label: "Northpeak Card", direction: "out" as const, count: 1, bankText: null },
      { id: "p3", key: "out:cornerstone network", label: "Cornerstone Network", direction: "out" as const, count: 5, bankText: "CSN ATM" },
    ];
    const out = { items: [], transfers: [], explanation: "", questions: [{ question: "What are these for?", payees: ["p1", "p2", "p3"], options: ["Loan"] }] };
    const { questions } = activityToSpecs(out as never, { payees }, [], "2027-01");
    expect(questions.map((q) => q.payees.map((p) => p.label))).toEqual([["Riverbend CU"]]);
    expect([isAtm("CSN ATMS"), isAtm("ATM WITHDRAWAL"), isAtm("Atmosphere Coffee")]).toEqual([true, true, false]);
  });

  it("doesn't give an occasional payee a monthly line of its own", () => {
    const payees = [
      { id: "p1", key: "out:lakeside power", label: "Lakeside Power", direction: "out" as const, count: 12, monthsSeen: 12, bankText: null },
      { id: "p2", key: "out:harbor grill", label: "Harbor Grill", direction: "out" as const, count: 2, monthsSeen: 2, bankText: null },
    ];
    const item = (name: string, id: string, category = "Utilities") => ({ action: "add", line_id: null, group: "EXPENSE", category, name, amount: "50", schedule: "MONTHLY", due_day: null, payees: [{ id, percent: 100 }], reason: "" });
    const out = { items: [item("Electric", "p1"), item("Harbor Grill", "p2", "Food"), item("Other", "p2", "Other")], transfers: [], questions: [], explanation: "" };
    const r = activityToSpecs(out as never, { period: { months: 12 }, payees }, [], "2027-01");
    expect(r.specs.map((x) => (x as { name: string }).name)).toEqual(["Electric", "Other"]);
    expect(r.explanation).toContain("comes out of Other");
  });

  it("plans a twice-a-year bill paid from savings in the months it's really due", () => {
    const payees = [{ id: "p1", key: "out:granite mutual", label: "Granite Mutual", direction: "out" as const, count: 2, monthsSeen: 2, bankText: null, lastSeen: "2026-09-14" }];
    const out = {
      items: [{ action: "add", line_id: null, group: "EXPENSE", category: "Insurance", name: "Auto insurance", amount: "640", schedule: "EVERY_N_MONTHS", every_months: 6, from_savings: true, due_day: null, payees: [{ id: "p1", percent: 100 }], reason: "" }],
      transfers: [],
      questions: [],
      explanation: "",
    };
    const r = activityToSpecs(out as never, { period: { months: 12 }, payees }, [], "2027-01");
    expect(r.specs).toHaveLength(1);
    expect(r.specs[0]).toMatchObject({ op: "add_line", schedule: "CUSTOM", intervalMonths: 6, fromSavings: true, startMonth: "2027-03", dueDay: 14, amount: 64000 });
    // A schedule the app can't plan isn't guessed at.
    const bad = activityToSpecs({ ...out, items: [{ ...out.items[0], every_months: 1000 }] } as never, { period: { months: 12 }, payees }, [], "2027-01");
    expect(bad.specs).toHaveLength(0);
  });
});
