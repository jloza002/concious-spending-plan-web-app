import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The invariant under test: auto-categorize only ever acts on transactions
 * that have NO category, and the write itself can't clobber one that gained a
 * category between the read and the write.
 */
const mockPrisma = {
  spendingPlan: { findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  transaction: { findMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  categoryMapping: { findMany: vi.fn() },
  $transaction: vi.fn(),
};
vi.mock("../db/client.js", () => ({ prisma: mockPrisma }));

const mockRecomputeNetIncome = vi.fn();
vi.mock("./net-income.service.js", () => ({
  recomputeNetIncome: mockRecomputeNetIncome,
  recomputeNetIncomeForPlans: vi.fn(),
}));

const { autoCategorizeUncategorized, deleteAllTransactions } = await import("./import.service.js");

const USER = "user-1";
const PLAN = "plan-1";

function mapping(descriptionNormalized: string, spendingCategory: string, spendingSubcategory: string) {
  return { descriptionNormalized, spendingCategory, spendingSubcategory, timesUsed: 3 };
}

type Write = { __args: { where: { id: { in: string[] }; spendingCategory: null }; data: Record<string, string> } };
const writes = () => mockPrisma.$transaction.mock.calls[0][0] as Write[];

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.spendingPlan.findFirst.mockResolvedValue({ id: PLAN });
  mockPrisma.spendingPlan.updateMany.mockResolvedValue({ count: 1 }); // the single-use claim succeeds
  mockPrisma.spendingPlan.update.mockResolvedValue({});
  mockPrisma.categoryMapping.findMany.mockResolvedValue([]);
  mockPrisma.transaction.updateMany.mockImplementation((args) => ({ __args: args }));
  mockPrisma.$transaction.mockResolvedValue([]);
});

describe("autoCategorizeUncategorized", () => {
  it("rejects a plan the caller does not own", async () => {
    mockPrisma.spendingPlan.findFirst.mockResolvedValue(null);
    await expect(autoCategorizeUncategorized(PLAN, "someone-else")).rejects.toMatchObject({ statusCode: 404 });
    expect(mockPrisma.transaction.findMany).not.toHaveBeenCalled();
  });

  it("only ever reads uncategorized, non-deleted rows of this plan", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([]);
    const result = await autoCategorizeUncategorized(PLAN, USER);

    expect(mockPrisma.transaction.findMany.mock.calls[0][0].where).toEqual({
      import: { spendingPlanId: PLAN },
      spendingCategory: null,
      deletedAt: null,
    });
    expect(result).toEqual({ total: 0, categorized: 0, transfers: 0 });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("guards every write with spendingCategory: null so a categorized row is never overwritten", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([{ id: "t1", description: "KROGER", type: "Sale" }]);
    mockPrisma.categoryMapping.findMany.mockResolvedValue([mapping("kroger", "fixed_costs", "Groceries")]);

    await autoCategorizeUncategorized(PLAN, USER);

    expect(writes()).toHaveLength(1);
    expect(writes()[0].__args).toEqual({
      where: { id: { in: ["t1"] }, spendingCategory: null },
      data: { spendingCategory: "fixed_costs", spendingSubcategory: "Groceries" },
    });
  });

  it("groups rows by category into one update each and leaves unmatched rows alone", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([
      { id: "t1", description: "KROGER", type: "Sale" },
      { id: "t2", description: "KROGER #12", type: "Sale" },
      { id: "t3", description: "NETFLIX.COM", type: "Sale" },
      { id: "t4", description: "SOME UNKNOWN MERCHANT", type: "Sale" },
    ]);
    mockPrisma.categoryMapping.findMany.mockResolvedValue([
      mapping("kroger", "fixed_costs", "Groceries"),
      mapping("netflix.com", "fixed_costs", "Subscriptions"),
    ]);

    const result = await autoCategorizeUncategorized(PLAN, USER);

    expect(writes()).toHaveLength(2);
    const grocery = writes().find((w) => w.__args.data.spendingSubcategory === "Groceries")!;
    expect([...grocery.__args.where.id.in].sort()).toEqual(["t1", "t2"]);
    expect(result).toEqual({ total: 4, categorized: 3, transfers: 0 });
  });

  it("after learned mappings, marks checking ↔ savings pairs as Transfer", async () => {
    const leg = (id: string, accountType: string, amount: number) => ({
      id,
      description: "Online Transfer",
      transactionDate: new Date("2026-12-02"),
      amount,
      accountType,
    });
    const rows = [leg("c1", "checking", -500), leg("s1", "savings", 500), { ...leg("k1", "checking", -20), description: "KROGER" }];
    mockPrisma.transaction.findMany
      .mockResolvedValueOnce(rows) // the uncategorized read
      .mockResolvedValueOnce(rows.slice(0, 2)); // what's still uncategorized once learned mappings ran
    mockPrisma.categoryMapping.findMany.mockResolvedValue([mapping("kroger", "fixed_costs", "Groceries")]);

    const result = await autoCategorizeUncategorized(PLAN, USER);

    const pairWrite = mockPrisma.transaction.updateMany.mock.calls.at(-1)![0];
    expect([...pairWrite.where.id.in].sort()).toEqual(["c1", "s1"]);
    expect(pairWrite.data).toEqual({ spendingCategory: "transfer", spendingSubcategory: "Transfer" });
    expect(mockPrisma.transaction.findMany.mock.invocationCallOrder[1]).toBeGreaterThan(
      mockPrisma.$transaction.mock.invocationCallOrder[0]
    );
    expect(result).toEqual({ total: 3, categorized: 3, transfers: 2 });
  });

  it("leaves a lone transfer leg uncategorized when the other account isn't in the plan", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([
      { id: "c1", description: "ONLINE TRANSFER TO SAVINGS", transactionDate: new Date("2026-12-02"), amount: -500, accountType: "checking" },
    ]);

    const result = await autoCategorizeUncategorized(PLAN, USER);

    expect(mockPrisma.transaction.updateMany).not.toHaveBeenCalled();
    expect(result).toEqual({ total: 1, categorized: 0, transfers: 0 });
  });

  it("applies a learned mapping even to transfer-sounding wording", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([
      { id: "t1", description: "TRANSFER TO LANDLORD", type: "Debit" },
    ]);
    mockPrisma.categoryMapping.findMany.mockResolvedValue([
      mapping("transfer to landlord", "fixed_costs", "Rent / Mortgage"),
    ]);

    const result = await autoCategorizeUncategorized(PLAN, USER);

    expect(writes()[0].__args.data.spendingSubcategory).toBe("Rent / Mortgage");
    expect(result.transfers).toBe(0);
  });

  it("is single-use: claims the plan with a conditional update before touching anything", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([]);
    await autoCategorizeUncategorized(PLAN, USER);

    expect(mockPrisma.spendingPlan.updateMany).toHaveBeenCalledWith({
      where: { id: PLAN, userId: USER, autoCategorizedAt: null },
      data: { autoCategorizedAt: expect.any(Date) },
    });
    expect(mockPrisma.spendingPlan.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      mockPrisma.transaction.findMany.mock.invocationCallOrder[0]
    );
  });

  it("refuses a second run (409) and reads/writes no transactions", async () => {
    mockPrisma.spendingPlan.updateMany.mockResolvedValue({ count: 0 }); // already stamped

    await expect(autoCategorizeUncategorized(PLAN, USER)).rejects.toMatchObject({ statusCode: 409 });
    expect(mockPrisma.transaction.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("releases the claim if the run fails, so the user can try again", async () => {
    mockPrisma.transaction.findMany.mockRejectedValue(new Error("db down"));

    await expect(autoCategorizeUncategorized(PLAN, USER)).rejects.toThrow("db down");
    expect(mockPrisma.spendingPlan.update).toHaveBeenCalledWith({
      where: { id: PLAN },
      data: { autoCategorizedAt: null },
    });
  });

  it("recomputes net income only when income rows were tagged", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([{ id: "t1", description: "ACME PAYROLL", type: "Credit" }]);
    mockPrisma.categoryMapping.findMany.mockResolvedValue([mapping("acme payroll", "income", "Paycheck / Salary")]);
    await autoCategorizeUncategorized(PLAN, USER);
    expect(mockRecomputeNetIncome).toHaveBeenCalledWith(PLAN);

    mockRecomputeNetIncome.mockClear();
    mockPrisma.transaction.findMany.mockResolvedValue([{ id: "t2", description: "TRANSFER OUT", type: "Debit" }]);
    mockPrisma.categoryMapping.findMany.mockResolvedValue([]);
    await autoCategorizeUncategorized(PLAN, USER);
    expect(mockRecomputeNetIncome).not.toHaveBeenCalled();
  });
});

describe("Reset Plan (deleteAllTransactions)", () => {
  it("re-enables Auto-Categorize, since nothing on the plan has been auto-categorized any more", async () => {
    mockPrisma.transaction.deleteMany.mockResolvedValue({ count: 12 });

    await deleteAllTransactions(PLAN, USER);

    expect(mockPrisma.spendingPlan.update).toHaveBeenCalledWith({
      where: { id: PLAN },
      data: { autoCategorizedAt: null },
    });
  });
});
