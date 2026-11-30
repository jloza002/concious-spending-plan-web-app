import { prisma } from "../db/client.js";
import { AppError } from "../middleware/error-handler.js";
import { MAX_BUDGET_CATEGORIES } from "@csp/shared";
import type { BudgetTargetItemInput } from "@csp/shared";

/** Shape returned to the client — label is denormalized off the category. */
export interface BudgetTargetResponse {
  id: string;
  userCategoryId: string;
  label: string;
  month: number;
  year: number;
  amount: number;
}

/**
 * All budget targets for one month.
 *
 * The category join deliberately does NOT filter on `deletedAt`: a month that
 * was budgeted before a category was archived must still render its label and
 * amount, which is what keeps historical months meaningful.
 */
export async function getBudgetTargets(
  userId: string,
  month: number,
  year: number
): Promise<BudgetTargetResponse[]> {
  const rows = await prisma.budgetTarget.findMany({
    where: { userId, month, year },
    include: { userCategory: { select: { label: true, sortOrder: true } } },
    orderBy: { createdAt: "asc" },
  });

  return rows.map((row) => ({
    id: row.id,
    userCategoryId: row.userCategoryId,
    label: row.userCategory.label,
    month: row.month,
    year: row.year,
    amount: Number(row.amount),
  }));
}

/**
 * Carry the most recent earlier month's budget into a (new) month.
 *
 * Called when a plan is created so the user never has to rebuild the budget by
 * hand. "Most recent earlier month that HAS a budget" rather than strictly the
 * month before, so a skipped month doesn't break the chain. Never overwrites: a
 * month that already has any budget rows (e.g. set ahead of time on the Budget
 * page) is left exactly as it is. Archived categories are skipped — they can't
 * be re-budgeted — and the ten-category cap is preserved.
 *
 * Returns how many targets were copied (0 when there was nothing to carry).
 */
export async function copyLatestBudgetForward(
  userId: string,
  month: number,
  year: number
): Promise<number> {
  const alreadyBudgeted = await prisma.budgetTarget.count({ where: { userId, month, year } });
  if (alreadyBudgeted > 0) return 0;

  const latest = await prisma.budgetTarget.findFirst({
    where: { userId, OR: [{ year: { lt: year } }, { year, month: { lt: month } }] },
    orderBy: [{ year: "desc" }, { month: "desc" }],
    select: { month: true, year: true },
  });
  if (!latest) return 0;

  const source = await prisma.budgetTarget.findMany({
    where: {
      userId,
      month: latest.month,
      year: latest.year,
      userCategory: { section: "fixed_costs", deletedAt: null },
    },
    orderBy: { createdAt: "asc" },
    take: MAX_BUDGET_CATEGORIES,
    select: { userCategoryId: true, amount: true },
  });
  if (source.length === 0) return 0;

  const result = await prisma.budgetTarget.createMany({
    data: source.map((t) => ({
      userId,
      userCategoryId: t.userCategoryId,
      month,
      year,
      amount: t.amount,
    })),
    skipDuplicates: true,
  });
  return result.count;
}

/**
 * Replace a month's budget wholesale.
 *
 * The client always sends the full set for the month, so this deletes and
 * recreates inside one transaction rather than diffing. That keeps the
 * ten-category cap a simple array-length check (enforced by the Zod schema)
 * and avoids partial-update races between the picker and the amount inputs.
 */
export async function setBudgetTargets(
  userId: string,
  month: number,
  year: number,
  targets: BudgetTargetItemInput[]
): Promise<BudgetTargetResponse[]> {
  if (targets.length > 0) {
    const ids = targets.map((t) => t.userCategoryId);

    // Ownership + section check. Archived categories are still accepted here:
    // re-saving a month that already includes a since-archived category must
    // not fail, otherwise editing one amount would wipe unrelated history.
    const categories = await prisma.userCategory.findMany({
      where: { id: { in: ids }, userId, section: "fixed_costs" },
      select: { id: true },
    });

    if (categories.length !== new Set(ids).size) {
      throw new AppError(
        "One or more categories are not valid fixed-cost categories for this account",
        400
      );
    }
  }

  await prisma.$transaction([
    prisma.budgetTarget.deleteMany({ where: { userId, month, year } }),
    prisma.budgetTarget.createMany({
      data: targets.map((t) => ({
        userId,
        userCategoryId: t.userCategoryId,
        month,
        year,
        amount: t.amount,
      })),
    }),
  ]);

  return getBudgetTargets(userId, month, year);
}
