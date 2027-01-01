-- Additive only; existing booking records remain unchanged.
ALTER TABLE "TuyaStayAccess" ADD COLUMN IF NOT EXISTS "isStandalone" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TuyaStayAccess" ADD COLUMN IF NOT EXISTS "pendingName" TEXT;
ALTER TABLE "TuyaStayAccess" ADD COLUMN IF NOT EXISTS "pendingPinCipher" TEXT;
ALTER TABLE "TuyaStayAccess" ADD COLUMN IF NOT EXISTS "pendingStartAt" TIMESTAMP(3);
ALTER TABLE "TuyaStayAccess" ADD COLUMN IF NOT EXISTS "pendingEndAt" TIMESTAMP(3);
