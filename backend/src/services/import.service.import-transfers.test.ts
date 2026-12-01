import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * importTransactions: transfers are only labeled once both legs are in the
 * plan — a single account's export never labels anything on its own — the
 * user's learned mappings still apply, and a row whose description the user
 * edited is still caught as a duplicate when the bank's original text is
 * imported again.
 */
const mockPrisma = {
  spendingPlan: { findFirst: vi.fn() },
  transaction: { findMany: vi.fn(), updateMany: vi.fn() },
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

/** A row as stored, for the transfer-pairing read. */
function stored(id: string, overrides: Record<string, unknown> = {}) {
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

const created = () =>
  mockPrisma.transactionImport.create.mock.calls[0][0].data.transactions.create as Array<Record<string, any>>;

/** The uncategorized checking/savings rows the pairing step sees after the import is written. */
let pairingCandidates: ReturnType<typeof stored>[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  pairingCandidates = [];
  mockPrisma.spendingPlan.findFirst.mockResolvedValue({ id: PLAN });
  mockPrisma.transaction.findMany.mockImplementation(async (args: { where: Record<string, unknown> }) => {
    if ("accountType" in args.where) return pairingCandidates;
    if ("importId" in args.where) return [{ id: "refetched" }];
    return []; // duplicate-detection read
  });
  mockPrisma.transaction.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.categoryMapping.findMany.mockResolvedValue([]);
  mockPrisma.transactionImport.create.mockResolvedValue({ id: "imp-2", transactions: [] });
});

describe("importTransactions — transfers", () => {
  it("does not label anything from the word 'transfer' alone", async () => {
    await importTransactions(PLAN, USER, [
      csvRow({ description: "ONLINE TRANSFER TO SAVINGS ...1234", amount: -500, accountType: "checking" }),
      csvRow({ description: "TRANSFER FROM SAVINGS ...1234", amount: 300, type: "Credit", accountType: "checking" }),
    ]);

    for (const row of created()) expect(row.spendingCategory).toBeNull();
  });

  it("with only one account imported, finds no pairs and writes nothing", async () => {
    mockPrisma.transactionImport.create.mockResolvedValue({ id: "imp-1", transactions: [{ id: "c1" }, { id: "c2" }] });
    pairingCandidates = [stored("c1"), stored("c2", { amount: 300 })];

    const result = await importTransactions(PLAN, USER, [csvRow(), csvRow()]);

    expect(mockPrisma.transaction.updateMany).not.toHaveBeenCalled();
    expect(result.transferPairs).toBe(0);
  });

  it("when the second account is imported, labels both legs — the new row and the existing one", async () => {
    mockPrisma.transactionImport.create.mockResolvedValue({ id: "imp-2", transactions: [{ id: "s1" }] });
    pairingCandidates = [
      stored("c1"), // from the earlier checking import
      stored("s1", { amount: 500, accountType: "savings", description: "Online Transfer from CHK ...1937" }),
    ];

    const result = await importTransactions(PLAN, USER, [csvRow({ amount: 500, accountType: "savings" })]);

    expect(mockPrisma.transaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          import: { spendingPlanId: PLAN },
          spendingCategory: null,
          deletedAt: null,
          accountType: { in: ["checking", "savings"] },
        },
      })
    );
    const write = mockPrisma.transaction.updateMany.mock.calls[0][0];
    expect([...write.where.id.in].sort()).toEqual(["c1", "s1"]);
    expect(write.where.spendingCategory).toBeNull();
    expect(write.data).toEqual({ spendingCategory: "transfer", spendingSubcategory: "Transfer" });
    expect(result.transferPairs).toBe(1);
    // The response carries the rows as they are after labeling.
    expect(result.transactions).toEqual([{ id: "refetched" }]);
  });

  it("treats a second checking import as another account and pairs checking → checking", async () => {
    mockPrisma.transactionImport.create.mockResolvedValue({ id: "imp-2", transactions: [{ id: "c2-in" }] });
    pairingCandidates = [
      stored("c1-out", { description: "Online Transfer to CHK ...5502" }), // first checking account
      stored("c2-in", { amount: 500, importId: "imp-2", description: "Online Transfer from CHK ...1937" }),
    ];

    const result = await importTransactions(PLAN, USER, [csvRow({ amount: 500, accountType: "checking" })]);

    expect([...mockPrisma.transaction.updateMany.mock.calls[0][0].where.id.in].sort()).toEqual(["c1-out", "c2-in"]);
    expect(result.transferPairs).toBe(1);
  });

  it("does not pair a charge and refund that both came in with the same checking import", async () => {
    mockPrisma.transactionImport.create.mockResolvedValue({ id: "imp-1", transactions: [{ id: "buy" }, { id: "refund" }] });
    pairingCandidates = [
      stored("buy", { description: "BEST BUY" }),
      stored("refund", { amount: 500, description: "BEST BUY RETURN" }),
    ];

    const result = await importTransactions(PLAN, USER, [csvRow(), csvRow()]);

    expect(mockPrisma.transaction.updateMany).not.toHaveBeenCalled();
    expect(result.transferPairs).toBe(0);
  });

  it("never pairs two older rows the user left uncategorized", async () => {
    mockPrisma.transactionImport.create.mockResolvedValue({ id: "imp-3", transactions: [{ id: "new" }] });
    pairingCandidates = [
      stored("old-out"),
      stored("old-in", { amount: 500, accountType: "savings" }),
      stored("new", { amount: -42.18, description: "SHELL OIL" }),
    ];

    const result = await importTransactions(PLAN, USER, [csvRow()]);

    expect(mockPrisma.transaction.updateMany).not.toHaveBeenCalled();
    expect(result.transferPairs).toBe(0);
  });

  it("still applies learned mappings on the way in", async () => {
    mockPrisma.categoryMapping.findMany.mockResolvedValue([
      { descriptionNormalized: "transfer to landlord", spendingCategory: "fixed_costs", spendingSubcategory: "Rent / Mortgage", timesUsed: 4 },
    ]);

    await importTransactions(PLAN, USER, [csvRow({ description: "TRANSFER TO LANDLORD", amount: -1800 })]);

    expect(created()[0]).toMatchObject({ spendingCategory: "fixed_costs", spendingSubcategory: "Rent / Mortgage" });
  });

  it("ignores any remembered 'transfer' mapping, so a lone leg isn't labeled by wording", async () => {
    await importTransactions(PLAN, USER, [csvRow()]);

    expect(mockPrisma.categoryMapping.findMany).toHaveBeenCalledWith({
      where: { userId: USER, spendingCategory: { not: "transfer" } },
    });
  });
});

describe("importTransactions — duplicates after a description edit", () => {
  function existingRows(rows: Array<Record<string, unknown>>) {
    mockPrisma.transaction.findMany.mockImplementation(async (args: { where: Record<string, unknown> }) =>
      "accountType" in args.where ? [] : rows
    );
  }

  it("flags the bank's original wording as a duplicate of a row the user renamed", async () => {
    existingRows([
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
    existingRows([
      { transactionDate: new Date("2026-08-07"), description: "Amazon", originalDescription: "AMZN Mktp US*2K4TT1", amount: -20 },
    ]);

    await importTransactions(PLAN, USER, [csvRow({ description: "Amazon", amount: -20 })]);
    expect(created()[0].isDuplicate).toBe(true);
  });
});
