import { describe, expect, it } from "vitest";
import { findTransferPairs, type TransferCandidate } from "./transfer.js";

function tx(id: string, overrides: Partial<TransferCandidate> = {}): TransferCandidate {
  return {
    id,
    transactionDate: new Date("2026-12-02"),
    amount: -500,
    accountType: "checking",
    description: "Online Transfer to SAV ...4821",
    importId: "imp-1",
    isManual: false,
    ...overrides,
  };
}

describe("findTransferPairs", () => {
  it("pairs money leaving checking with the same amount arriving in savings", () => {
    const pairs = findTransferPairs([
      tx("out"),
      tx("in", { amount: 500, accountType: "savings", description: "Online Transfer from CHK ...1937" }),
    ]);
    expect(pairs).toEqual([["out", "in"]]);
  });

  it("works in the other direction too (savings → checking)", () => {
    const pairs = findTransferPairs([
      tx("out", { accountType: "savings", amount: -300 }),
      tx("in", { accountType: "checking", amount: 300 }),
    ]);
    expect(pairs).toEqual([["out", "in"]]);
  });

  it("never labels a single account's rows on their own, whatever the wording", () => {
    expect(
      findTransferPairs([
        tx("a", { description: "Online Transfer to SAV ...4821" }),
        tx("b", { amount: 500, description: "Online Transfer from SAV ...4821" }),
      ])
    ).toEqual([]);
  });

  it("matches on amount and account, not on the word 'transfer'", () => {
    const pairs = findTransferPairs([
      tx("out", { description: "ACH WEB 0091" }),
      tx("in", { amount: 500, accountType: "savings", description: "DEPOSIT" }),
    ]);
    expect(pairs).toEqual([["out", "in"]]);
  });

  it("requires the amounts to match to the cent", () => {
    expect(
      findTransferPairs([tx("out", { amount: -500 }), tx("in", { amount: 500.01, accountType: "savings" })])
    ).toEqual([]);
  });

  it("accepts legs up to 3 days apart, but not 4", () => {
    const inside = findTransferPairs([
      tx("out"),
      tx("in", { amount: 500, accountType: "savings", transactionDate: new Date("2026-12-05") }),
    ]);
    const outside = findTransferPairs([
      tx("out"),
      tx("in", { amount: 500, accountType: "savings", transactionDate: new Date("2026-12-06") }),
    ]);
    expect(inside).toHaveLength(1);
    expect(outside).toEqual([]);
  });

  it("does not pair a charge and a same-amount refund within one account's import", () => {
    expect(
      findTransferPairs([
        tx("charge", { description: "BEST BUY" }),
        tx("refund", { amount: 500, description: "BEST BUY RETURN" }),
      ])
    ).toEqual([]);
  });

  it("pairs checking → checking when the legs came from different imports", () => {
    const pairs = findTransferPairs([
      tx("out", { importId: "imp-chase" }),
      tx("in", { amount: 500, importId: "imp-ally" }),
    ]);
    expect(pairs).toEqual([["out", "in"]]);
  });

  it("pairs savings → savings when the legs came from different imports", () => {
    const pairs = findTransferPairs([
      tx("out", { accountType: "savings", importId: "imp-1" }),
      tx("in", { accountType: "savings", amount: 500, importId: "imp-2" }),
    ]);
    expect(pairs).toEqual([["out", "in"]]);
  });

  it("does not take a manually added row as proof of a second account of the same type", () => {
    expect(
      findTransferPairs([tx("out"), tx("in", { amount: 500, importId: "imp-manual", isManual: true })])
    ).toEqual([]);
  });

  it("still pairs checking ↔ savings inside a single file that holds both accounts", () => {
    const pairs = findTransferPairs([tx("out"), tx("in", { amount: 500, accountType: "savings" })]);
    expect(pairs).toEqual([["out", "in"]]);
  });

  it("ignores credit cards and rows with no account type", () => {
    expect(findTransferPairs([tx("out"), tx("in", { amount: 500, accountType: "credit_card" })])).toEqual([]);
    expect(findTransferPairs([tx("out"), tx("in", { amount: 500, accountType: null })])).toEqual([]);
  });

  it("never treats a peer-payment app as one leg", () => {
    expect(
      findTransferPairs([
        tx("out", { description: "Zelle Transfer to Jordan Smith", amount: -45 }),
        tx("in", { amount: 45, accountType: "savings" }),
      ])
    ).toEqual([]);
  });

  it("uses each transaction once, pairing the closest dates first", () => {
    const pairs = findTransferPairs([
      tx("out-1", { transactionDate: new Date("2026-12-01") }),
      tx("out-2", { transactionDate: new Date("2026-12-03") }),
      tx("in-a", { amount: 500, accountType: "savings", transactionDate: new Date("2026-12-03") }),
    ]);
    expect(pairs).toEqual([["out-2", "in-a"]]);
  });

  it("pairs repeated equal transfers one-to-one", () => {
    const pairs = findTransferPairs([
      tx("out-1", { transactionDate: new Date("2026-12-01") }),
      tx("out-2", { transactionDate: new Date("2026-12-15") }),
      tx("in-1", { amount: 500, accountType: "savings", transactionDate: new Date("2026-12-01") }),
      tx("in-2", { amount: 500, accountType: "savings", transactionDate: new Date("2026-12-16") }),
    ]);
    expect(pairs).toEqual([
      ["out-1", "in-1"],
      ["out-2", "in-2"],
    ]);
  });

  it("with mustInclude, only counts pairs that involve at least one of those rows", () => {
    const rows = [
      tx("old-out", { transactionDate: new Date("2026-12-01") }),
      tx("old-in", { amount: 500, accountType: "savings", transactionDate: new Date("2026-12-01") }),
      tx("new-out", { amount: -250, transactionDate: new Date("2026-12-16") }),
      tx("old-in-250", { amount: 250, accountType: "savings", transactionDate: new Date("2026-12-16") }),
    ];
    expect(findTransferPairs(rows, new Set(["new-out"]))).toEqual([["new-out", "old-in-250"]]);
  });
});
