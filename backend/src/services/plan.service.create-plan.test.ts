import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * createPlan carry-over: a new month starts from the previous month's net worth
 * (assets / investments / savings / debt) and budget, instead of from zero.
 */
const mockPrisma = {
  spendingPlan: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  userCategory: { findMany: vi.fn() },
};
vi.mock("../db/client.js", () => ({ prisma: mockPrisma }));

const mockEnsureLibrary = vi.fn();
vi.mock("./user-category.service.js", () => ({ ensureUserCategoryLibrary: mockEnsureLibrary }));

const mockCopyBudget = vi.fn();
vi.mock("./budget-target.service.js", () => ({ copyLatestBudgetForward: mockCopyBudget }));

const { createPlan } = await import("./plan.service.js");

const USER = "user-1";

function planRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "plan-new",
    userId: USER,
    month: 9,
    year: 2026,
    assets: 0,
    investmentsNw: 0,
    savingsNw: 0,
    debt: 0,
    grossMonthlyIncome: 0,
    netMonthlyIncome: 0,
    netMonthlyIncomeManual: 0,
    includeMiscellaneous: true,
    notes: null,
    customTransactionTypes: [],
    isLocked: false,
    lineItems: [],
    createdAt: new Date("2026-09-01"),
    updatedAt: new Date("2026-09-01"),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.spendingPlan.findUnique.mockResolvedValue(null);
  mockPrisma.userCategory.findMany.mockResolvedValue([]);
  mockPrisma.spendingPlan.create.mockImplementation(async ({ data }) => planRow({ ...data, lineItems: [] }));
});

describe("createPlan — net worth carry-over", () => {
  it("starts the new plan from the previous plan's net worth", async () => {
    mockPrisma.spendingPlan.findFirst.mockResolvedValue({
      assets: "42000.00",
      investmentsNw: "18500.00",
      savingsNw: "9200.00",
      debt: "6400.00",
      grossMonthlyIncome: "6000",
      netMonthlyIncome: "4300",
      netMonthlyIncomeManual: "4300",
      lineItems: [],
    });

    await createPlan(USER, 9, 2026);

    const data = mockPrisma.spendingPlan.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ assets: 42000, investmentsNw: 18500, savingsNw: 9200, debt: 6400 });
  });

  it("leaves net worth at the database default (0) for a user's first plan", async () => {
    mockPrisma.spendingPlan.findFirst.mockResolvedValue(null);

    await createPlan(USER, 9, 2026);

    const data = mockPrisma.spendingPlan.create.mock.calls[0][0].data;
    expect(data.assets).toBeUndefined();
    expect(data.investmentsNw).toBeUndefined();
    expect(data.savingsNw).toBeUndefined();
    expect(data.debt).toBeUndefined();
  });

  it("looks for the chronologically previous plan, not just the latest one created", async () => {
    mockPrisma.spendingPlan.findFirst.mockResolvedValue(null);
    await createPlan(USER, 9, 2026);

    const query = mockPrisma.spendingPlan.findFirst.mock.calls[0][0];
    expect(query.where.OR).toEqual([{ year: { lt: 2026 } }, { year: 2026, month: { lt: 9 } }]);
    expect(query.orderBy).toEqual([{ year: "desc" }, { month: "desc" }]);
  });
});

describe("createPlan — budget carry-over", () => {
  it("carries the latest earlier budget into the new month, before creating the plan", async () => {
    mockPrisma.spendingPlan.findFirst.mockResolvedValue(null);
    const order: string[] = [];
    mockCopyBudget.mockImplementation(async () => void order.push("budget"));
    mockPrisma.spendingPlan.create.mockImplementation(async ({ data }) => {
      order.push("plan");
      return planRow({ ...data, lineItems: [] });
    });

    await createPlan(USER, 9, 2026);

    expect(mockCopyBudget).toHaveBeenCalledWith(USER, 9, 2026);
    expect(order).toEqual(["budget", "plan"]);
  });

  it("does not touch the budget when the plan already exists (409)", async () => {
    mockPrisma.spendingPlan.findUnique.mockResolvedValue({ id: "existing" });
    await expect(createPlan(USER, 9, 2026)).rejects.toMatchObject({ statusCode: 409 });
    expect(mockCopyBudget).not.toHaveBeenCalled();
  });
});
