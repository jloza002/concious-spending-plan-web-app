-- Remember the bank's original description once a user edits it, so category
-- learning and duplicate detection can still match what future imports contain.
ALTER TABLE "transactions" ADD COLUMN "original_description" VARCHAR(500);
