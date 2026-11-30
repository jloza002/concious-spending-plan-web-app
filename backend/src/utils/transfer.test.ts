import { describe, expect, it } from "vitest";
import { isTransferTransaction } from "./transfer.js";

describe("isTransferTransaction", () => {
  it.each([
    "ONLINE TRANSFER TO SAVINGS ...1234",
    "Transfer from Checking 5678",
    "XFER TO SAV",
    "Mobile Transfer - Incoming",
    "ACH Transfer",
  ])("flags %s", (description) => {
    expect(isTransferTransaction({ description, type: "Debit" })).toBe(true);
  });

  it("flags rows the bank already typed as a transfer (normalized to Adjustment)", () => {
    expect(isTransferTransaction({ description: "PARTNER FI 4471", type: "Adjustment" })).toBe(true);
  });

  it.each([
    "WHOLE FOODS MARKET #2591",
    "Transferwise subscription", // word boundary: "transferwise" is not "transfer"
    "PAYROLL ACME CORP",
  ])("does not flag ordinary rows: %s", (description) => {
    expect(isTransferTransaction({ description, type: "Sale" })).toBe(false);
  });

  it.each([
    "ZELLE TRANSFER FROM J SMITH",
    "Venmo transfer cashout",
    "CASH APP TRANSFER",
    "PayPal Transfer",
  ])("does not treat peer-payment apps as account transfers: %s", (description) => {
    expect(isTransferTransaction({ description, type: "Credit" })).toBe(false);
  });
});
