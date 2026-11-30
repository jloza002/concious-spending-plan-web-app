-- Auto-Categorize is single-use per plan: remember when it ran so the button
-- stays disabled across reloads and devices. Nullable, no backfill: every
-- existing plan starts as "not yet run".
ALTER TABLE "spending_plans" ADD COLUMN "auto_categorized_at" TIMESTAMP(3);
