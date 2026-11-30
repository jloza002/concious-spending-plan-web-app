import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_BUDGET_CATEGORIES } from "@csp/shared";

/**
 * copyLatestBudgetForward runs when a plan is created: the most recent earlier
 * month's budget is carried into the new month, but never over one that already
 * exists, never from the future, and never with archived categories.
 */
const mockPrisma = {
  budgetTarget: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), createMany: vi.fn() },
};
vi.mock("../db/client.js", () => ({ prisma: mockPrisma }));

const { copyLatestBudgetForward } = await import("./budget-target.service.js");

const USER = "user-1";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.budgetTarget.count.mockResolvedValue(0);
  mockPrisma.budgetTarget.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));
});

describe("copyLatestBudgetForward", () => {
  it("never overwrites a month that already has a budget", async () => {
    mockPrisma.budgetTarget.count.mockResolvedValue(2);

    expect(await copyLatestBudgetForward(USER, 9, 2026)).toBe(0);
    expect(mockPrisma.budgetTarget.createMany).not.toHaveBeenCalled();
  });

  it("copies nothing when no earlier month has a budget", async () => {
    mockPrisma.budgetTarget.findFirst.mockResolvedValue(null);

    expect(await copyLatestBudgetForward(USER, 9, 2026)).toBe(0);
    expect(mockPrisma.budgetTarget.createMany).not.toHaveBeenCalled();
  });

  it("looks only at EARLIER months, newest first (so a skipped month doesn't break the chain)", async () => {
    mockPrisma.budgetTarget.findFirst.mockResolvedValue(null);
    await copyLatestBudgetForward(USER, 9, 2026);

    const query = mockPrisma.budgetTarget.findFirst.mock.calls[0][0];
    expect(query.where).toEqual({
      userId: USER,
      OR: [{ year: { lt: 2026 } }, { year: 2026, month: { lt: 9 } }],
    });
    expect(query.orderBy).toEqual([{ year: "desc" }, { month: "desc" }]);
  });

  it("copies categories and amounts from that month into the new one", async () => {
    mockPrisma.budgetTarget.findFirst.mockResolvedValue({ month: 7, year: 2026 });
    mockPrisma.budgetTarget.findMany.mockResolvedValue([
      { userCategoryId: "cat-rent", amount: 2100 },
      { userCategoryId: "cat-groceries", amount: 650 },
    ]);

    const copied = await copyLatestBudgetForward(USER, 9, 2026);

    expect(copied).toBe(2);
    expect(mockPrisma.budgetTarget.createMany).toHaveBeenCalledWith({
      data: [
        { userId: USER, userCategoryId: "cat-rent", month: 9, year: 2026, amount: 2100 },
        { userId: USER, userCategoryId: "cat-groceries", month: 9, year: 2026, amount: 650 },
      ],
      skipDuplicates: true,
    });
  });

  it("only sources active fixed-cost categories, capped at the budget limit", async () => {
    mockPrisma.budgetTarget.findFirst.mockResolvedValue({ month: 8, year: 2026 });
    mockPrisma.budgetTarget.findMany.mockResolvedValue([]);

    await copyLatestBudgetForward(USER, 9, 2026);

    const query = mockPrisma.budgetTarget.findMany.mock.calls[0][0];
    expect(query.where).toMatchObject({
      userId: USER,
      month: 8,
      year: 2026,
      userCategory: { section: "fixed_costs", deletedAt: null },
    });
    expect(query.take).toBe(MAX_BUDGET_CATEGORIES);
  });

  it("copies nothing when every source category has since been archived", async () => {
    mockPrisma.budgetTarget.findFirst.mockResolvedValue({ month: 8, year: 2026 });
    mockPrisma.budgetTarget.findMany.mockResolvedValue([]);

    expect(await copyLatestBudgetForward(USER, 9, 2026)).toBe(0);
    expect(mockPrisma.budgetTarget.createMany).not.toHaveBeenCalled();
  });
});
