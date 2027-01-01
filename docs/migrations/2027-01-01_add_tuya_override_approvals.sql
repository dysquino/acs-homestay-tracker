-- Additive approval storage and defaults for new rows only. The current
-- production settings row is not changed by this migration.
ALTER TABLE "TuyaStayAccess" ADD COLUMN IF NOT EXISTS "approvedWarnings" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "TuyaAccessSettings" ALTER COLUMN "earlyMinutes" SET DEFAULT 30;
ALTER TABLE "TuyaAccessSettings" ALTER COLUMN "lateMinutes" SET DEFAULT 30;
