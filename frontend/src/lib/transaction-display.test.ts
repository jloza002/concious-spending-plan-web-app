import { describe, expect, it } from "vitest";
import { formatDateMDY, formatSignedCurrency, sumTransactionAmounts } from "./transaction-display";

describe("formatDateMDY", () => {
  it("reformats YYYY-MM-DD as MM/dd/yyyy", () => {
    expect(formatDateMDY("2026-08-07")).toBe("08/07/2026");
    expect(formatDateMDY("2026-12-31")).toBe("12/31/2026");
  });

  it("keeps the calendar day exactly as given (no timezone shift)", () => {
    expect(formatDateMDY("2026-01-01")).toBe("01/01/2026");
  });

  it("tolerates a trailing timestamp", () => {
    expect(formatDateMDY("2026-08-07T00:00:00.000Z")).toBe("08/07/2026");
  });

  it("returns anything it can't parse unchanged", () => {
    expect(formatDateMDY("")).toBe("");
    expect(formatDateMDY("Aug 7")).toBe("Aug 7");
  });
});

describe("sumTransactionAmounts", () => {
  it("nets spending (negative) against income (positive)", () => {
    expect(sumTransactionAmounts([{ amount: -50.25 }, { amount: 200 }, { amount: -10 }])).toBe(139.75);
  });

  it("does not accumulate floating-point drift", () => {
    expect(sumTransactionAmounts([{ amount: 0.1 }, { amount: 0.2 }])).toBe(0.3);
    expect(sumTransactionAmounts(Array.from({ length: 10 }, () => ({ amount: -0.1 })))).toBe(-1);
  });

  it("is zero for an empty set", () => {
    expect(sumTransactionAmounts([])).toBe(0);
  });
});

describe("formatSignedCurrency", () => {
  it("puts the minus sign before the dollar sign and groups thousands", () => {
    expect(formatSignedCurrency(-1234.5)).toBe("-$1,234.50");
    expect(formatSignedCurrency(1234.5)).toBe("$1,234.50");
  });

  it("always shows two decimals, and zero has no sign", () => {
    expect(formatSignedCurrency(0)).toBe("$0.00");
    expect(formatSignedCurrency(-0.004)).toBe("$0.00");
  });
});
