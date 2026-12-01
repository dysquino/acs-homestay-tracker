-- Allow a turnover to be closed explicitly when nobody cleaned and no payout
-- or cleaning expense is required. Existing cleaning records are unchanged.

ALTER TYPE "public"."CleaningPaymentStatus" ADD VALUE IF NOT EXISTS 'NOT_REQUIRED';
