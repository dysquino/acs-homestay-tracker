-- Optional, unconfirmed last-four-digit suggestion. Existing saved codes are untouched.
ALTER TABLE "StayPreparation" ADD COLUMN IF NOT EXISTS "suggestedPasscodeSuffix" TEXT;
