"use server";

import { prisma } from "@/lib/prisma";
import type { Booking, BookingInput } from "@/lib/types";
import { validateBooking } from "@/lib/validation";

import {
  bookingFromDb,
  bookingPatchToDb,
  isoToDate,
} from "./mappers";
import { requireSiteAccess } from "./access";
import { loadBookings } from "./loaders";
import { assertNoAirbnbClash } from "./airbnb-calendar";
import { createBookingWithTurnover } from "./booking-create";
import { assertNoOverlap, assertNotBlocked } from "./overlap";
import { invalidateTuyaWindows, requestTuyaSync, revokeBeforeBookingDelete, tuyaInstalled, requireActiveAccessConfirmation, withTuyaLease } from "./tuya-lifecycle";

export async function listBookings(): Promise<Booking[]> {
  await requireSiteAccess();
  return loadBookings();
}

/** A booking plus its turnover cleaning, in one transaction (see booking-create.ts). */
export async function createBooking(
  input: BookingInput,
): Promise<Booking> {
  await requireSiteAccess();
  validateBooking(input);
  if (input.source === "direct") await assertNoAirbnbClash(input.checkIn, input.checkOut);
  const booking = await withTuyaLease(() => prisma.$transaction((tx) => createBookingWithTurnover(tx, input)));
  requestTuyaSync();
  return bookingFromDb(booking);
}

/**
 * When a booking's check-out date actually changes, the turnover cleaning
 * that was sitting on the old check-out date moves with it. A cleaning
 * someone rescheduled by hand (date no longer equals the old check-out), or
 * one already completed, is left alone — so editing an unrelated field such
 * as the payment status never touches the cleaning schedule.
 */
export async function updateBooking(
  id: string,
  patch: Partial<BookingInput>,
  activeLockConfirmed?: boolean,
): Promise<void> {
  await requireSiteAccess();
  // The Airbnb check may read Airbnb's feed, so it runs before the transaction.
  const before = bookingFromDb(await prisma.booking.findUniqueOrThrow({ where: { id } }));
  const after = { ...before, ...patch };
  const datesMove = after.checkIn !== before.checkIn || after.checkOut !== before.checkOut;
  if (after.source === "direct" && (datesMove || before.source !== "direct")) {
    await assertNoAirbnbClash(after.checkIn, after.checkOut);
  }
  await withTuyaLease(() => prisma.$transaction(async (tx) => {
    const existing = await tx.booking.findUniqueOrThrow({ where: { id } });
    const current = bookingFromDb(existing);
    const next = { ...current, ...patch };
    validateBooking(next);
    // Only when the dates move, so a booking that overlapped from before
    // double bookings were blocked can still have its payment etc. updated.
    const moved = next.checkIn !== current.checkIn || next.checkOut !== current.checkOut;
    if (moved) {
      if(tuyaInstalled()){
        const managed=await tx.tuyaStayAccess.findUnique({where:{bookingId:id}});
        const now=Date.now();
        if(managed?.startAt&&managed?.endAt&&+managed.startAt<=now&&+managed.endAt>now&&!["REVOKED","EXPIRED"].includes(managed.status)) requireActiveAccessConfirmation(activeLockConfirmed===true);
      }
      await assertNoOverlap(tx, isoToDate(next.checkIn), isoToDate(next.checkOut), id);
    }
    if (next.source === "direct" && (moved || current.source !== "direct")) {
      await assertNotBlocked(tx, isoToDate(next.checkIn), isoToDate(next.checkOut));
    }

    await tx.booking.update({ where: { id }, data: bookingPatchToDb(patch) });
    if (moved) await invalidateTuyaWindows(tx);

    if (patch.checkOut !== undefined && patch.checkOut !== current.checkOut) {
      const moved = await tx.cleaningSchedule.findMany({
        where: { bookingId: id, status: "SCHEDULED", date: existing.checkOut },
        select: { id: true },
      });
      const ids = moved.map((c) => c.id);
      const date = isoToDate(patch.checkOut);
      await tx.cleaningSchedule.updateMany({ where: { id: { in: ids } }, data: { date } });
      // A prepaid cleaning's expense is dated on the cleaning; move it too.
      await tx.expense.updateMany({ where: { cleaningId: { in: ids } }, data: { date } });
    }
  }));
  if (datesMove) requestTuyaSync();
}

/**
 * Deleting a booking drops any turnover that was auto-created and never
 * touched (no cleaner, no notes), and unlinks (rather than deletes) any turnover with real work
 * recorded against it — same rule as the old client-side store.
 *
 * `withCleanings` deletes every linked cleaning instead — for a cancelled
 * stay whose (e.g. imported, pre-paid) cleaning never happened. A paid
 * cleaning's expense goes with it via the schema's onDelete: Cascade.
 */
export async function deleteBooking(
  id: string,
  { withCleanings = false, activeLockConfirmed }: { withCleanings?: boolean; activeLockConfirmed?: boolean } = {},
): Promise<void> {
  await requireSiteAccess();
  await withTuyaLease(async()=>{
    await revokeBeforeBookingDelete(id,activeLockConfirmed);
    await prisma.$transaction(async (tx) => {
    if (withCleanings) {
      await tx.cleaningSchedule.deleteMany({ where: { bookingId: id } });
    }
    await tx.cleaningSchedule.deleteMany({
      where: {
        bookingId: id,
        status: "SCHEDULED",
        paymentStatus: "UNPAID",
        cleanerName: "",
        notes: "",
      },
    });
    await tx.cleaningSchedule.updateMany({
      where: { bookingId: id },
      data: { bookingId: null },
    });
    await tx.booking.delete({ where: { id } });
    await invalidateTuyaWindows(tx);
    });
  });
  requestTuyaSync();
}
