import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPrisma = {
  transaction: { findMany: vi.fn(), updateMany: vi.fn() },
};
vi.mock("../db/client.js", () => ({ prisma: mockPrisma }));

const mockRecomputeNetIncomeForPlans = vi.fn();
vi.mock("./net-income.service.js", () => ({
  recomputeNetIncome: vi.fn(),
  recomputeNetIncomeForPlans: mockRecomputeNetIncomeForPlans,
}));

const { bulkRestoreTransactions } = await import("./import.service.js");

const USER = "user-1";
const ownedRow = (id: string, spendingCategory: string | null = null, spendingPlanId = "plan-1") => ({
  id,
  spendingCategory,
  import: { spendingPlanId },
});

beforeEach(() => vi.clearAllMocks());

describe("bulkRestoreTransactions", () => {
  it("restores every id once ownership of all of them is confirmed", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([ownedRow("a"), ownedRow("b")]);
    await bulkRestoreTransactions(["a", "b"], USER);

    expect(mockPrisma.transaction.findMany.mock.calls[0][0].where).toEqual({
      id: { in: ["a", "b"] },
      import: { spendingPlan: { userId: USER } },
    });
    expect(mockPrisma.transaction.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["a", "b"] } },
      data: { deletedAt: null },
    });
  });

  it("rejects the whole request, restoring nothing, if any id is not the caller's", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([ownedRow("a")]); // "b" belongs to someone else
    await expect(bulkRestoreTransactions(["a", "b"], USER)).rejects.toMatchObject({ statusCode: 404 });
    expect(mockPrisma.transaction.updateMany).not.toHaveBeenCalled();
  });

  it("recomputes net income for plans that had income rows restored", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([
      ownedRow("a", "income", "plan-1"),
      ownedRow("b", "fixed_costs", "plan-2"),
    ]);
    await bulkRestoreTransactions(["a", "b"], USER);
    expect(mockRecomputeNetIncomeForPlans).toHaveBeenCalledWith(["plan-1"]);
  });

  it("skips the recompute when no income rows were restored", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([ownedRow("a", "fixed_costs")]);
    await bulkRestoreTransactions(["a"], USER);
    expect(mockRecomputeNetIncomeForPlans).not.toHaveBeenCalled();
  });
});
