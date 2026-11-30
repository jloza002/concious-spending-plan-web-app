import { describe, expect, it } from "vitest";
import {
  assignCategorySchema,
  bulkRestoreTransactionsSchema,
  manualTransactionSchema,
  updateTransactionDescriptionSchema,
} from "./transaction";
import { TRANSFER_CATEGORY, TRANSFER_LABEL } from "../constants/categories";

describe("assignCategorySchema", () => {
  it("accepts the system Transfer category", () => {
    const result = assignCategorySchema.safeParse({
      spendingCategory: TRANSFER_CATEGORY,
      spendingSubcategory: TRANSFER_LABEL,
    });
    expect(result.success).toBe(true);
  });

  it("still rejects a category that doesn't exist", () => {
    expect(assignCategorySchema.safeParse({ spendingCategory: "bogus", spendingSubcategory: null }).success).toBe(false);
  });

  it("still allows clearing the category", () => {
    expect(assignCategorySchema.safeParse({ spendingCategory: null, spendingSubcategory: null }).success).toBe(true);
  });
});

describe("manualTransactionSchema", () => {
  const base = { transactionDate: "2026-08-07", description: "Coffee", amount: -4.5 };

  it("takes an optional account type", () => {
    expect(manualTransactionSchema.parse({ ...base, accountType: "checking" }).accountType).toBe("checking");
    expect(manualTransactionSchema.parse(base).accountType).toBeUndefined();
  });

  it("rejects an account type that isn't one of the three", () => {
    expect(manualTransactionSchema.safeParse({ ...base, accountType: "brokerage" }).success).toBe(false);
  });
});

describe("updateTransactionDescriptionSchema", () => {
  it("trims the description", () => {
    expect(updateTransactionDescriptionSchema.parse({ description: "  Amazon  " }).description).toBe("Amazon");
  });

  it("rejects an empty or whitespace-only description", () => {
    expect(updateTransactionDescriptionSchema.safeParse({ description: "" }).success).toBe(false);
    expect(updateTransactionDescriptionSchema.safeParse({ description: "   " }).success).toBe(false);
  });

  it("rejects a description longer than the column allows", () => {
    expect(updateTransactionDescriptionSchema.safeParse({ description: "x".repeat(501) }).success).toBe(false);
    expect(updateTransactionDescriptionSchema.safeParse({ description: "x".repeat(500) }).success).toBe(true);
  });
});

describe("bulkRestoreTransactionsSchema", () => {
  const id = "0b0f3e0e-8d1c-4b5e-9a57-6f2f0a7a1c11";

  it("accepts a list of uuids", () => {
    expect(bulkRestoreTransactionsSchema.safeParse({ transactionIds: [id] }).success).toBe(true);
  });

  it("rejects an empty list and non-uuid ids", () => {
    expect(bulkRestoreTransactionsSchema.safeParse({ transactionIds: [] }).success).toBe(false);
    expect(bulkRestoreTransactionsSchema.safeParse({ transactionIds: ["not-a-uuid"] }).success).toBe(false);
  });
});
