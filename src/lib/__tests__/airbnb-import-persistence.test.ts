import { beforeEach, describe, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  booking: {
    findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(),
    createManyAndReturn: vi.fn(), update: vi.fn(),
  },
  cleaningSchedule: { createMany: vi.fn() },
  stayPreparation: { createMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
  airbnbCsvImport: { upsert: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } }));
vi.mock("@/lib/data/access", () => ({ requireSiteAccess: vi.fn(async () => undefined) }));

import { importAirbnbBookings, type ImportInstruction } from "../data/import";

const row = {
  action: "create", paymentStatus: "pending", confirmationCode: "HMTEST0001",
  guestName: "Test Guest", checkIn: "2099-03-01", checkOut: "2099-03-03",
  totalPayout: 1200, platformFee: 100, passcodeSuffix: "0042",
} satisfies ImportInstruction;

beforeEach(() => {
  vi.clearAllMocks();
  tx.booking.findMany.mockResolvedValue([]);
  tx.booking.findFirst.mockResolvedValue(null);
  tx.booking.findUnique.mockResolvedValue({ id: "manual", confirmationCode: null });
  tx.booking.createManyAndReturn.mockResolvedValue([
    { id: "new-booking", confirmationCode: row.confirmationCode, checkOut: new Date("2099-03-03T00:00:00Z") },
  ]);
});

describe("Airbnb import passcode persistence", () => {
  it("stores only an unconfirmed suggestion and leaves payment status intact", async () => {
    await expect(importAirbnbBookings([row], "Test owner")).resolves.toMatchObject({ created: 1, updated: 0 });
    expect(tx.booking.createManyAndReturn).toHaveBeenCalledWith({ data: [expect.objectContaining({ contactInfo: "", paymentStatus: "PENDING" })] });
    expect(tx.stayPreparation.createMany).toHaveBeenCalledWith({ data: [{ bookingId: "new-booking", suggestedPasscodeSuffix: "0042" }] });
  });

  it("does not add an arrival record when Contact was omitted", async () => {
    await importAirbnbBookings([{ ...row, passcodeSuffix: undefined }], "Test owner");
    expect(tx.stayPreparation.createMany).not.toHaveBeenCalled();
  });

  it("rejects invalid or longer values before changing a booking", async () => {
    await expect(importAirbnbBookings([{ ...row, passcodeSuffix: "1234567" }], "Test owner")).rejects.toThrow(/invalid passcode suggestion/);
    expect(tx.booking.createManyAndReturn).not.toHaveBeenCalled();
  });

  it("does not overwrite a saved passcode when linking a manual booking", async () => {
    const linked: ImportInstruction = { ...row, action: "update", bookingId: "manual" };
    await importAirbnbBookings([linked], "Test owner");
    expect(tx.stayPreparation.upsert).toHaveBeenCalledWith({
      where: { bookingId: "manual" },
      create: { bookingId: "manual", suggestedPasscodeSuffix: "0042" },
      update: {},
    });
    expect(tx.stayPreparation.updateMany).toHaveBeenCalledWith({
      where: { bookingId: "manual", doorPasscode: "", suggestedPasscodeSuffix: null },
      data: { suggestedPasscodeSuffix: "0042" },
    });
  });

  it("does not duplicate or replace an already imported reservation", async () => {
    tx.booking.findMany.mockResolvedValue([{ confirmationCode: row.confirmationCode }]);
    await expect(importAirbnbBookings([row], "Test owner")).resolves.toMatchObject({ created: 0, updated: 0, skipped: 1 });
    expect(tx.stayPreparation.createMany).not.toHaveBeenCalled();
    expect(tx.stayPreparation.upsert).not.toHaveBeenCalled();
  });
});
