# Tuya guest access — staged integration

## Workflow
- New confirmed Airbnb CSV imports (including Pending) and approved direct requests queue one managed code per booking. The first attempt runs after the transaction; the protected hourly notification workflow retries and reconciles the queue, including a recheck within 24 hours of arrival. No dependency on payout or the owner's computer.
- A random seven-digit PIN is generated, encrypted at rest with AES-GCM, and submitted to the one configured Wi-Fi lock with a scheduled validity period. Guest phone/name and Airbnb code are not sent to Tuya.
- Default 180 minutes early/late only without adjacent stays. Same-day turnover defaults to standard times; explicit overrides must preserve the configurable cleaning gap (default 60 min). Calendar-only, legacy manual-code, and maintenance neighbors are treated conservatively. Date movement and new bookings invalidate stale confirmations. An overlapping external temporary password blocks issuance; it is never modified.
- Code is shown only after Tuya reports the exact named, linked password was sent and its timestamps match. Copying arrival instructions rechecks the lock and access plan. The tracker does not send guest messages or remotely unlock the door.
- Existing stays and manually entered codes are never bulk-enrolled. Managers can explicitly prepare an existing stay with the additional lock admin key. A capacity limit queues the booking; lost/ambiguous create responses are reconciled by opaque name and timestamp instead of blindly creating again.
- Deleting a booking revokes only its managed password. The booking remains when revocation isn't confirmed; a pending revocation is retried. An active stay requires the separate administrator key. If the cloud no longer returns a removed record, the owner must verify removal at the lock/app and confirm it in the tracker; the API list is also checked. Audit events retain status (not PINs).

## Installation / activation checklist (do not activate on a live guest)
1. Apply **only** the additive SQL in `docs/migrations/2027-01-01_add_tuya_stay_access.sql` to production before deploying this branch. No existing bookings or guest codes are changed by that migration.
2. In Vercel's **Production-only** environment variables, set:
   - `TUYA_LOCK_INSTALLED=true`
   - `TUYA_LOCK_ENABLED=false` (leave off until testing and owner approval)
   - `TUYA_CLIENT_ID`, `TUYA_CLIENT_SECRET`, `TUYA_DEVICE_ID` from the owner's Singapore Smart Home cloud project; never put the secret in chat or commit it.
   - `TUYA_PIN_KEY`: a separate 32-byte Base64 key, e.g. generated privately with `openssl rand -base64 32`; store in the owner's password manager. Rotation requires a managed data migration.
   - `TUYA_ADMIN_KEY`: a separate random owner-only confirmation key of at least 24 characters, e.g. `openssl rand -hex 24`. Do not share it with guests.
   - Existing `SITE_PASSWORD` and `CRON_SECRET` are also required. Do not set Tuya secrets in Preview or Development.
3. Deploy while writes are disabled. The Settings → Door access read-only connection test checks the signed API and lists temporary-password metadata without showing or changing any password.
4. **Owner confirms access audience first.** The current tracker uses a shared site access code, not per-person authentication. Anyone with that site code can view confirmed guest codes and approve/create bookings, which will automatically queue access. Only the separate owner key permits manual enrollment, explicit overrides and active-code revocation. Rotate the site code if anyone outside the trusted managing team knows it; do not enable on a publicly shared tracker. Prefer individual sign-in before expanding manager access.
5. Before a controlled real-lock pilot, make sure there are no guests present, inspect existing manual codes/validity and confirm Tuya API plan rights. Choose a specifically authorized disposable test booking on a vacant interval, verify physical delivery via Tuya/app and the actual keypad, then verify deletion. Only then enable the automation. Never automatically backfill historical or existing manual codes.
6. To pause new writes, set `TUYA_LOCK_ENABLED=false` and redeploy. Keep INSTALLED true to retain managed-record checks; existing codes may remain valid until expiry/revocation in Tuya. Review the audit records before removing any credentials. If the GitHub schedule is delayed or paused, the dashboard shows unresolved codes for manual review; never send unverified access instructions.

## API sources
- [Tuya cloud request signatures](https://developer.tuya.com/en/docs/iot/new-singnature?id=Kbw0q34cs2e5g)
- [Temporary password management and ticket encryption](https://developer.tuya.com/en/docs/cloud/doorlock-api-password?id=Kbe2nztqcoapu)
- [Smart Lock API](https://developer.tuya.com/en/docs/cloud/smart-door-lock?id=K9jgsgd4cgysr), Wi-Fi password phases and remote status.

## Verification status
Automated tests use fake keys, booking records and mock Tuya responses. A successful read in the owner's API Explorer establishes project access to the list API, not successful physical provisioning/revocation. No actual lock mutations or production migration are performed as part of the staged development.
