"use server";

import { extractPasscodeSuffix, normalizeAirbnbContact, newAirbnbCleaning } from "@/lib/airbnb-import";
import { prisma } from "@/lib/prisma";
import type { BookingInput, PaymentStatus } from "@/lib/types";
import { ValidationError, validateBooking } from "@/lib/validation";

import { requireSiteAccess } from "./access";
import { bookingToDb, cleaningToDb, dateToISO, isoToDate } from "./mappers";
import { assertNoOverlap } from "./overlap";
import { rangesOverlap } from "@/lib/dates";
import { enqueueTuyaAccess, invalidateTuyaWindows, requestTuyaSync, withTuyaLease } from "./tuya-lifecycle";

export type AirbnbImportPaymentStatus = Extract<PaymentStatus, "paid" | "pending">;

type ImportInstructionFields = {
  confirmationCode: string;
  guestName: string;
  checkIn: string;
  checkOut: string;
  totalPayout: number;
  platformFee: number;
  passcodeSuffix?: string;
  contactInfo?: string;
  paymentStatus: AirbnbImportPaymentStatus;
};

/** One row of a previewed Airbnb import, already turned into a decision. */
export type ImportInstruction = ImportInstructionFields &
  (
    | { action: "create" }
    /** For "update": the hand-entered booking to link and correct. */
    | { action: "update"; bookingId: string }
  );

export type AirbnbImportStatus = {
  importedAt: string;
  importedBy: string;
  created: number;
  updated: number;
  skipped: number;
};

export type ImportResult = AirbnbImportStatus;

const MAX_ROWS = 500;
const CODE = /^[A-Za-z0-9]{6,32}$/;

/**
 * Applies a previewed Airbnb import in ONE transaction — all rows or none.
 *
 * - create: an Airbnb booking with the payment status selected in the preview,
 *   plus an unassigned, scheduled, unpaid turnover cleaning at the fixed
 *   cleaning fee. A finished stay does not prove that cleaning happened or
 *   that a cleaner was paid.
 * - update: a hand-entered booking with the same guest and dates gets the
 *   confirmation code and the corrected payout; nothing else is touched.
 * - a confirmation code that already exists is skipped, so importing the same
 *   file twice is harmless.
 *
 * The client's preview is not trusted: every row is validated again here.
 */
export async function importAirbnbBookings(
  items: ImportInstruction[],
  actor: string,
): Promise<ImportResult> {
  await requireSiteAccess();
  if (!Array.isArray(items) || items.length === 0) throw new ValidationError("Nothing to import.");
  if (items.length > MAX_ROWS) throw new ValidationError(`Import at most ${MAX_ROWS} bookings at a time.`);
  if (typeof actor !== "string" || !actor.trim()) throw new ValidationError("Missing user.");

  const candidates = items.map((item) => {
    if (typeof item.confirmationCode !== "string" || !CODE.test(item.confirmationCode)) {
      throw new ValidationError("A row has an invalid confirmation code.");
    }
    if (item.passcodeSuffix !== undefined &&
        (typeof item.passcodeSuffix !== "string" || !/^\d{4}$/.test(item.passcodeSuffix))) {
      throw new ValidationError("A row has an invalid passcode suggestion.");
    }
    if (item.paymentStatus !== "paid" && item.paymentStatus !== "pending") {
      throw new ValidationError("A row has an invalid payment status.");
    }
    const contactInfo = item.contactInfo === undefined ? "" :
      typeof item.contactInfo === "string" ? normalizeAirbnbContact(item.contactInfo) : undefined;
    if (contactInfo === undefined) throw new ValidationError("A row has invalid contact information.");
    const contactSuffix = extractPasscodeSuffix(contactInfo);
    if (contactSuffix && item.passcodeSuffix && contactSuffix !== item.passcodeSuffix) {
      throw new ValidationError("A row has conflicting contact details.");
    }
    const suffix = item.passcodeSuffix ?? contactSuffix;
    const paymentStatus = item.paymentStatus;
    const input: BookingInput = {
      guestName: item.guestName,
      source: "airbnb",
      checkIn: item.checkIn,
      checkOut: item.checkOut,
      guestsCount: 1, // the export doesn't include a guest count
      totalPayout: item.totalPayout,
      // An Airbnb stay has no rate of its own: the owner doesn't set the
      // rate, Airbnb does.
      nightlyRate: null,
      cleaningFee: null,
      platformFee: item.platformFee,
      paymentStatus,
      contactInfo,
      notes: "",
      createdBy: actor.trim(),
    };
    validateBooking(input);
    return { item: { ...item, passcodeSuffix: suffix }, input };
  });

  const codes = candidates.map((c) => c.item.confirmationCode);
  if (new Set(codes).size !== codes.length) {
    throw new ValidationError("The same confirmation code appears twice in this import.");
  }

  const result = await withTuyaLease(() => prisma.$transaction(
    async (tx) => {
      const already = new Map(
        (
          await tx.booking.findMany({
            where: { confirmationCode: { in: codes } },
            select: { confirmationCode: true, id: true },
          })
        ).map((b) => [b.confirmationCode, b.id]),
      );

      let skipped = 0;
      let updated = 0;
      const toCreate: typeof candidates = [];

      for (const c of candidates) {
        if (c.item.action === "update") {
          const existing = c.item.bookingId
            ? await tx.booking.findUnique({ where: { id: c.item.bookingId } })
            : null;
          if (!existing || (existing.confirmationCode && existing.confirmationCode !== c.item.confirmationCode) ||
              (already.has(c.item.confirmationCode) && already.get(c.item.confirmationCode) !== existing.id) ||
              dateToISO(existing.checkIn) !== c.input.checkIn || dateToISO(existing.checkOut) !== c.input.checkOut ||
              (existing.confirmationCode ? existing.source !== "AIRBNB" :
                existing.guestName.trim().toLowerCase() !== c.input.guestName.trim().toLowerCase())) {
            throw new ValidationError(`Can't link ${c.item.guestName}: that booking changed. Reload and try again.`);
          }
          const linking = !existing.confirmationCode;
          const paidNow = c.input.paymentStatus === "paid" && existing.paymentStatus === "PENDING";
          const contact = !existing.contactInfo.trim() && c.input.contactInfo ? c.input.contactInfo : undefined;
          // A re-import can fill missing contact or promote a pending payout,
          // but never downgrade paid, replace an edited contact, or create a receipt.
          if (linking || paidNow || contact) {
            await tx.booking.update({
              where: { id: existing.id },
              data: {
                ...(linking ? { confirmationCode: c.item.confirmationCode, source: "AIRBNB" as const } : {}),
                ...(linking || paidNow ? { totalPayout: c.input.totalPayout, platformFee: c.input.platformFee } : {}),
                ...(paidNow ? { paymentStatus: "PAID" as const } : {}),
                ...(contact ? { contactInfo: contact } : {}),
              },
            });
            const existingContact = existing.contactInfo.trim();
            const agrees = !existingContact || (c.input.contactInfo
              ? normalizeAirbnbContact(existingContact) === c.input.contactInfo
              : extractPasscodeSuffix(existingContact) === c.item.passcodeSuffix);
            if (c.item.passcodeSuffix && agrees) {
              await tx.stayPreparation.upsert({
                where: { bookingId: existing.id },
                create: { bookingId: existing.id, suggestedPasscodeSuffix: c.item.passcodeSuffix },
                update: {},
              });
              await tx.stayPreparation.updateMany({
                where: { bookingId: existing.id, doorPasscode: "", suggestedPasscodeSuffix: null },
                data: { suggestedPasscodeSuffix: c.item.passcodeSuffix },
              });
            }
            if(linking) await enqueueTuyaAccess(tx,existing);
            if(linking) await invalidateTuyaWindows(tx);
            updated++;
          } else {
            skipped++;
          }
        } else if (already.has(c.item.confirmationCode)) {
          skipped++;
        } else {
          toCreate.push(c);
        }
      }

      // No double bookings: against what's saved, and within this file.
      for (const [i, c] of toCreate.entries()) {
        await assertNoOverlap(tx, isoToDate(c.input.checkIn), isoToDate(c.input.checkOut));
        const twin = toCreate
          .slice(0, i)
          .find((o) => rangesOverlap(o.input.checkIn, o.input.checkOut, c.input.checkIn, c.input.checkOut));
        if (twin) {
          throw new ValidationError(`${c.item.guestName} and ${twin.item.guestName} overlap in this file.`);
        }
      }

      if (toCreate.length > 0) {
        const bookings = await tx.booking.createManyAndReturn({
          data: toCreate.map((c) => ({
            ...bookingToDb(c.input),
            confirmationCode: c.item.confirmationCode,
          })),
        });
        for (const booking of bookings) await enqueueTuyaAccess(tx,booking);
        await invalidateTuyaWindows(tx);
        const suffixes = new Map(toCreate.map((c) => [c.item.confirmationCode, c.item.passcodeSuffix]));
        const suggestions = bookings.flatMap((b) => {
          const suffix = b.confirmationCode ? suffixes.get(b.confirmationCode) : undefined;
          return suffix ? [{ bookingId: b.id, suggestedPasscodeSuffix: suffix }] : [];
        });
        if (suggestions.length) await tx.stayPreparation.createMany({ data: suggestions });
        await tx.cleaningSchedule.createMany({
          data: bookings.map((b) =>
            cleaningToDb(newAirbnbCleaning(dateToISO(b.checkOut), b.id, actor.trim())),
          ),
        });
      }

      const importedAt = new Date();
      const summary = { created: toCreate.length, updated, skipped };
      await tx.airbnbCsvImport.upsert({
        where: { id: "latest" },
        create: { id: "latest", importedAt, importedBy: actor.trim(), ...summary },
        update: { importedAt, importedBy: actor.trim(), ...summary },
      });

      return { ...summary, importedAt: importedAt.toISOString(), importedBy: actor.trim() };
    },
    { timeout: 60_000, maxWait: 10_000 },
  ));
  requestTuyaSync();
  return result;
}

/** The last completed CSV import, or null before the first one. */
export async function getLatestAirbnbImport(): Promise<AirbnbImportStatus | null> {
  await requireSiteAccess();
  try {
    const row = await prisma.airbnbCsvImport.findUnique({ where: { id: "latest" } });
    return row ? { ...row, importedAt: row.importedAt.toISOString() } : null;
  } catch {
    // Keep the rest of the app usable while a deployment's schema update is
    // still catching up. The first successful import will require the table.
    return null;
  }
}
