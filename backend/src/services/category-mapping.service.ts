import { TRANSFER_CATEGORY } from "@csp/shared";
import { prisma } from "../db/client.js";
import { normalizeDescription } from "../utils/normalize.js";
import { AppError } from "../middleware/error-handler.js";

/** Get all category mappings for a user */
export async function getMappings(userId: string) {
  return prisma.categoryMapping.findMany({
    where: { userId },
    orderBy: { timesUsed: "desc" },
  });
}

/**
 * Save or update a category mapping.
 * If a mapping for this description already exists, update it.
 */
export async function saveMappingFromDescription(
  userId: string,
  rawDescription: string,
  spendingCategory: string,
  spendingSubcategory: string
) {
  const descriptionNormalized = normalizeDescription(rawDescription);

  return prisma.categoryMapping.upsert({
    where: {
      userId_descriptionNormalized: { userId, descriptionNormalized },
    },
    update: {
      spendingCategory,
      spendingSubcategory,
      timesUsed: { increment: 1 },
      lastUsedAt: new Date(),
    },
    create: {
      userId,
      descriptionNormalized,
      spendingCategory,
      spendingSubcategory,
    },
  });
}

/**
 * Learn a category for a transaction under every wording it's known by: the
 * displayed description and, if the user edited it, the bank's original text.
 * Future imports carry the bank's wording, so learning only the edited text
 * would never fire for them; learning only the original would ignore the
 * cleaned-up name the user chose.
 *
 * Transfer is never learned: it's decided by pairing legs across accounts, and
 * a remembered wording would label the next single-account import's lone leg.
 */
export async function saveMappingsForTransaction(
  userId: string,
  tx: { description: string; originalDescription?: string | null },
  spendingCategory: string,
  spendingSubcategory: string
) {
  if (spendingCategory === TRANSFER_CATEGORY) return;
  const seen = new Set<string>();
  for (const text of [tx.description, tx.originalDescription]) {
    if (!text) continue;
    const norm = normalizeDescription(text);
    // Skip wordings that normalize to nothing (e.g. all punctuation/digits) — a
    // blank memory key would match every description that also normalizes blank.
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    await saveMappingFromDescription(userId, text, spendingCategory, spendingSubcategory);
  }
}

/** Delete a category mapping */
export async function deleteMapping(mappingId: string, userId: string) {
  const mapping = await prisma.categoryMapping.findFirst({
    where: { id: mappingId, userId },
  });
  if (!mapping) {
    throw new AppError("Category mapping not found", 404);
  }

  await prisma.categoryMapping.delete({ where: { id: mappingId } });
}
