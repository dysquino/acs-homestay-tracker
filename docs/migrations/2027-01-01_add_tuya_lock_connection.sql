-- New encrypted configuration table; no existing data changed.
CREATE TABLE IF NOT EXISTS "TuyaLockConnection" (
  "id" TEXT PRIMARY KEY DEFAULT 'default',
  "credentialCipher" TEXT NOT NULL,
  "keySource" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "testedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL
);
