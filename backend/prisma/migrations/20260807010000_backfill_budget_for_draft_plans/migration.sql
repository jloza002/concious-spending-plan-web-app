-- New plans now copy the most recent earlier month's budget automatically
-- (createPlan -> copyLatestBudgetForward), and the manual "Copy last month's
-- budget" button is gone. This one-time backfill gives the same result to plans
-- that already exist, so nobody is left with an empty budget and no way to carry
-- one forward.
--
-- Scope is deliberately narrow:
--   * UNLOCKED (draft) plans only — locked months are history and must not
--     change under the dashboard's Spending vs Plan figures.
--   * Only when that month has no budget rows at all (never overwrites).
--   * Only from the most recent EARLIER month that has a budget, and only
--     for active (not archived) fixed-cost categories.
-- Idempotent: re-running finds the month already has rows and inserts nothing.
INSERT INTO "budget_targets" ("id", "user_id", "user_category_id", "month", "year", "amount", "updated_at")
SELECT gen_random_uuid(), sp."user_id", bt."user_category_id", sp."month", sp."year", bt."amount", NOW()
FROM "spending_plans" sp
JOIN LATERAL (
  SELECT b."month", b."year"
  FROM "budget_targets" b
  WHERE b."user_id" = sp."user_id"
    AND (b."year" < sp."year" OR (b."year" = sp."year" AND b."month" < sp."month"))
  ORDER BY b."year" DESC, b."month" DESC
  LIMIT 1
) src ON TRUE
JOIN "budget_targets" bt
  ON bt."user_id" = sp."user_id" AND bt."month" = src."month" AND bt."year" = src."year"
JOIN "user_categories" uc
  ON uc."id" = bt."user_category_id" AND uc."section" = 'fixed_costs' AND uc."deleted_at" IS NULL
WHERE sp."is_locked" = false
  AND NOT EXISTS (
    SELECT 1 FROM "budget_targets" existing
    WHERE existing."user_id" = sp."user_id"
      AND existing."month" = sp."month"
      AND existing."year" = sp."year"
  )
ON CONFLICT ("user_id", "user_category_id", "month", "year") DO NOTHING;
