import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Editing a description must (a) keep the bank's original text, (b) feed the
 * category-learning memory under BOTH wordings when the row is categorized, and
 * (c) stay scoped to the owner.
 */
const mockPrisma = {
  transaction: { findUnique: vi.fn(), update: vi.fn() },
  categoryMapping: { upsert: vi.fn() },
};
vi.mock("../db/client.js", () => ({ prisma: mockPrisma }));
vi.mock("./net-income.service.js", () => ({
  recomputeNetIncome: vi.fn(),
  recomputeNetIncomeForPlans: vi.fn(),
}));

const { updateTransactionDescription } = await import("./import.service.js");

const USER = "user-1";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "tx-1",
    importId: "imp-1",
    transactionDate: new Date("2026-08-07"),
    postDate: new Date("2026-08-07"),
    description: "AMZN Mktp US*2K4TT1",
    originalDescription: null,
    originalCategory: null,
    type: "Sale",
    amount: -20,
    memo: null,
    spendingCategory: null,
    spendingSubcategory: null,
    accountType: null,
    isDuplicate: false,
    isManual: false,
    import: { spendingPlan: { userId: USER } },
    ...overrides,
  };
}

const learnedKeys = () =>
  mockPrisma.categoryMapping.upsert.mock.calls.map(
    (c) => c[0].where.userId_descriptionNormalized.descriptionNormalized as string
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.categoryMapping.upsert.mockResolvedValue({});
  // Like the real client, update() returns the stored row with the changes merged in.
  mockPrisma.transaction.update.mockImplementation(async ({ data }) => ({
    ...(await mockPrisma.transaction.findUnique.mock.results.at(-1)?.value),
    ...data,
  }));
});

describe("updateTransactionDescription", () => {
  it("404s for a transaction that belongs to someone else", async () => {
    mockPrisma.transaction.findUnique.mockResolvedValue(row({ import: { spendingPlan: { userId: "other" } } }));
    await expect(updateTransactionDescription("tx-1", USER, "Amazon")).rejects.toMatchObject({ statusCode: 404 });
    expect(mockPrisma.transaction.update).not.toHaveBeenCalled();
  });

  it("keeps the bank's text in originalDescription on the first edit", async () => {
    mockPrisma.transaction.findUnique.mockResolvedValue(row());
    const result = await updateTransactionDescription("tx-1", USER, "Amazon");

    expect(mockPrisma.transaction.update.mock.calls[0][0].data).toEqual({
      description: "Amazon",
      originalDescription: "AMZN Mktp US*2K4TT1",
    });
    expect(result.description).toBe("Amazon");
    expect(result.originalDescription).toBe("AMZN Mktp US*2K4TT1");
  });

  it("does not overwrite the stashed bank text on later edits", async () => {
    mockPrisma.transaction.findUnique.mockResolvedValue(
      row({ description: "Amazon", originalDescription: "AMZN Mktp US*2K4TT1" })
    );
    await updateTransactionDescription("tx-1", USER, "Amazon Prime");
    expect(mockPrisma.transaction.update.mock.calls[0][0].data.originalDescription).toBe("AMZN Mktp US*2K4TT1");
  });

  it("clears the stash when edited back to the bank's text", async () => {
    mockPrisma.transaction.findUnique.mockResolvedValue(
      row({ description: "Amazon", originalDescription: "AMZN Mktp US*2K4TT1" })
    );
    await updateTransactionDescription("tx-1", USER, "AMZN Mktp US*2K4TT1");
    expect(mockPrisma.transaction.update.mock.calls[0][0].data.originalDescription).toBeNull();
  });

  it("teaches the category memory BOTH the new and the original wording when categorized", async () => {
    mockPrisma.transaction.findUnique.mockResolvedValue(
      row({ spendingCategory: "fixed_costs", spendingSubcategory: "Subscriptions" })
    );
    await updateTransactionDescription("tx-1", USER, "Amazon");

    expect(learnedKeys().sort()).toEqual(["amazon", "amzn mktp us"]);
    expect(mockPrisma.categoryMapping.upsert.mock.calls[0][0].create).toMatchObject({
      spendingCategory: "fixed_costs",
      spendingSubcategory: "Subscriptions",
    });
  });

  it("never learns Transfer — that comes from pairing accounts, not from wording", async () => {
    mockPrisma.transaction.findUnique.mockResolvedValue(
      row({ description: "Online Transfer to SAV", spendingCategory: "transfer", spendingSubcategory: "Transfer" })
    );
    await updateTransactionDescription("tx-1", USER, "Move to savings");
    expect(mockPrisma.categoryMapping.upsert).not.toHaveBeenCalled();
  });

  it("learns nothing while the transaction is still uncategorized", async () => {
    mockPrisma.transaction.findUnique.mockResolvedValue(row());
    await updateTransactionDescription("tx-1", USER, "Amazon");
    expect(mockPrisma.categoryMapping.upsert).not.toHaveBeenCalled();
  });

  it("is a no-op write when the text did not change", async () => {
    mockPrisma.transaction.findUnique.mockResolvedValue(row({ description: "Amazon" }));
    await updateTransactionDescription("tx-1", USER, "  Amazon  ");
    expect(mockPrisma.transaction.update).not.toHaveBeenCalled();
  });
});
