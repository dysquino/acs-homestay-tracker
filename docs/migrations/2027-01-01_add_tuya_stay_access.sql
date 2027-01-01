-- Additive, apply before deploying or enabling Tuya. No existing records changed.
CREATE TABLE IF NOT EXISTS "TuyaStayAccess" (
 "bookingId" TEXT PRIMARY KEY, "deviceId" TEXT NOT NULL, "remoteName" TEXT NOT NULL UNIQUE,
 "remoteId" TEXT, "pinCipher" TEXT, "status" TEXT NOT NULL DEFAULT 'QUEUED',
 "startAt" TIMESTAMP(3), "endAt" TIMESTAMP(3), "earlyMinutes" INTEGER, "lateMinutes" INTEGER,
 "verifiedAt" TIMESTAMP(3), "lastError" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "TuyaStayAccess_status_idx" ON "TuyaStayAccess"("status");
CREATE TABLE IF NOT EXISTS "TuyaAccessEvent" (
 "id" TEXT PRIMARY KEY, "bookingId" TEXT NOT NULL, "action" TEXT NOT NULL,
 "detail" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "TuyaAccessEvent_bookingId_createdAt_idx" ON "TuyaAccessEvent"("bookingId","createdAt");
CREATE TABLE IF NOT EXISTS "TuyaAccessLease" (
 "id" TEXT PRIMARY KEY, "token" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE IF NOT EXISTS "TuyaAccessSettings" (
 "id" TEXT PRIMARY KEY, "earlyMinutes" INTEGER NOT NULL DEFAULT 180,
 "lateMinutes" INTEGER NOT NULL DEFAULT 180, "cleaningMinutes" INTEGER NOT NULL DEFAULT 60
);
