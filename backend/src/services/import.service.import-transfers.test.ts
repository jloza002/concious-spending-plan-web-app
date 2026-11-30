import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * importTransactions: transfers are tagged with the system Transfer category on
 * the way in, the user's learned mappings still win, and a row whose
 * description the user edited is still caught as a duplicate when the bank's
 * original text is imported again.
 */
const mockPrisma = {
  spendingPlan: { findFirst: vi.fn() },
  transaction: { findMany: vi.fn() },
  categoryMapping: { findMany: vi.fn() },
  transactionImport: { create: vi.fn() },
};
vi.mock("../db/client.js", () => ({ prisma: mockPrisma }));
vi.mock("./net-income.service.js", () => ({
  recomputeNetIncome: vi.fn(),
  recomputeNetIncomeForPlans: vi.fn(),
}));

const { importTransactions } = await import("./import.service.js");

const USER = "user-1";
const PLAN = "plan-1";

function csvRow(overrides: Record<string, unknown> = {}) {
  return {
    transactionDate: "2026-08-07",
    postDate: "2026-08-07",
    description: "WHOLE FOODS",
    type: "Sale" as const,
    amount: -10,
    ...overrides,
  };
}

const created = () =>
  mockPrisma.transactionImport.create.mock.calls[0][0].data.transactions.create as Array<Record<string, any>>;

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.spendingPlan.findFirst.mockResolvedValue({ id: PLAN });
  mockPrisma.transaction.findMany.mockResolvedValue([]);
  mockPrisma.categoryMapping.findMany.mockResolvedValue([]);
  mockPrisma.transactionImport.create.mockResolvedValue({ transactions: [] });
});

describe("importTransactions — transfers", () => {
  it("tags an outgoing and an incoming transfer with the Transfer category", async () => {
    await importTransactions(PLAN, USER, [
      csvRow({ description: "ONLINE TRANSFER TO SAVINGS ...1234", amount: -500 }),
      csvRow({ description: "TRANSFER FROM CHECKING ...5678", amount: 500, type: "Credit" }),
      csvRow({ description: "WHOLE FOODS" }),
    ]);

    const [out, inbound, groceries] = created();
    expect(out).toMatchObject({ spendingCategory: "transfer", spendingSubcategory: "Transfer" });
    expect(inbound).toMatchObject({ spendingCategory: "transfer", spendingSubcategory: "Transfer" });
    expect(groceries).toMatchObject({ spendingCategory: null, spendingSubcategory: null });
  });

  it("a learned mapping beats the transfer rule", async () => {
    mockPrisma.categoryMapping.findMany.mockResolvedValue([
      { descriptionNormalized: "transfer to landlord", spendingCategory: "fixed_costs", spendingSubcategory: "Rent / Mortgage", timesUsed: 4 },
    ]);

    await importTransactions(PLAN, USER, [csvRow({ description: "TRANSFER TO LANDLORD", amount: -1800 })]);

    expect(created()[0]).toMatchObject({ spendingCategory: "fixed_costs", spendingSubcategory: "Rent / Mortgage" });
  });

  it("does not turn a Zelle you received into a transfer", async () => {
    await importTransactions(PLAN, USER, [
      csvRow({ description: "ZELLE TRANSFER FROM J SMITH", amount: 200, type: "Credit" }),
    ]);
    expect(created()[0].spendingCategory).toBeNull();
  });
});

describe("importTransactions — duplicates after a description edit", () => {
  it("flags the bank's original wording as a duplicate of a row the user renamed", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([
      {
        transactionDate: new Date("2026-08-07"),
        description: "Amazon",
        originalDescription: "AMZN Mktp US*2K4TT1",
        amount: -20,
      },
    ]);

    await importTransactions(PLAN, USER, [
      csvRow({ description: "AMZN Mktp US*2K4TT1", amount: -20 }),
      csvRow({ description: "SOMETHING ELSE", amount: -20 }),
    ]);

    const [reimported, other] = created();
    expect(reimported.isDuplicate).toBe(true);
    expect(other.isDuplicate).toBe(false);
  });

  it("still flags a duplicate by the edited wording too", async () => {
    mockPrisma.transaction.findMany.mockResolvedValue([
      { transactionDate: new Date("2026-08-07"), description: "Amazon", originalDescription: "AMZN Mktp US*2K4TT1", amount: -20 },
    ]);

    await importTransactions(PLAN, USER, [csvRow({ description: "Amazon", amount: -20 })]);
    expect(created()[0].isDuplicate).toBe(true);
  });
});
