import { describe, expect, it } from "vitest";

import {
  messageVariables,
  previewDoorPasscode,
  containsDoorPasscodeVariable,
  renderGuestMessage,
  suggestDoorPasscode,
} from "../stay-preparation";
import type { Booking } from "../types";

const booking: Booking = {
  id: "booking-1",
  guestName: "Mika",
  source: "direct",
  checkIn: "2026-10-20",
  checkOut: "2026-10-23",
  guestsCount: 2,
  totalPayout: 5000,
  nightlyRate: null,
  cleaningFee: null,
  platformFee: 0,
  paymentStatus: "paid",
  contactInfo: "",
  notes: "",
  createdBy: "Owner",
  confirmationCode: null,
  hasPaymentScreenshot: false,
  paymentScreenshotMime: null,
  hasIdPhoto: false,
  idPhotoMime: null,
};

describe("guest message templates", () => {
  it("renders every supported variable for a booking", () => {
    const variables = messageVariables(
      booking,
      "ACs WiFi",
      "island-wifi",
      "4821",
      "2:00 PM",
      "11:00 AM",
      "The ACs",
    );
    expect(
      renderGuestMessage(
        "Hi {{guest_name}} | {{check_in_time}} {{check_in}} | {{check_out_time}} {{check_out}} | {{wifi_name}} | {{wifi_password}} | {{door_passcode}} | {{host_signature}}",
        variables,
      ),
    ).toBe("Hi Mika | 2:00 PM Oct 20, 2026 | 11:00 AM Oct 23, 2026 | ACs WiFi | island-wifi | 4821 | The ACs");
  });

  it("previews the nominated code without admin warnings in guest-facing instructions", () => {
    const body = "Hi {{guest_name}}, door access: {{door_passcode}}";
    const draft = (verified: string, nominated?: string) => renderGuestMessage(body, messageVariables(booking, "", "", previewDoorPasscode(verified, nominated), "2:00 PM", "11:00 AM", ""));
    expect(draft("", "1234567#")).toBe("Hi Mika, door access: 1234567#");
    expect(draft("1234567#", "7654321#")).toBe("Hi Mika, door access: 1234567#");
    expect(containsDoorPasscodeVariable(body)).toBe(true);
    expect(containsDoorPasscodeVariable("{{ DOOR_PASSCODE }}")).toBe(true);
    expect(containsDoorPasscodeVariable("Hi {{guest_name}}")).toBe(false);
  });

  it("shows useful prompts when stay details have not been added", () => {
    const variables = messageVariables(booking, "", "", "", "", "", "");
    expect(renderGuestMessage("{{check_in_time}} / {{check_out_time}} / {{wifi_name}} / {{wifi_password}} / {{door_passcode}} / {{host_signature}}", variables)).toBe(
      "[add check-in time] / [add check-out time] / [add Wi-Fi name] / [add Wi-Fi password] / [add door passcode] / [add host signature]",
    );
  });

  it("leaves unknown variables visible instead of silently deleting them", () => {
    const variables = messageVariables(booking, "ACs WiFi", "wifi", "1234", "2:00 PM", "11:00 AM", "The ACs");
    expect(renderGuestMessage("{{guest_name}} {{unknown_value}}", variables)).toBe(
      "Mika {{unknown_value}}",
    );
  });

  it("prefills Airbnb suggestions with seven digits plus keypad terminator, preserving leading zeroes", () => {
    expect(suggestDoorPasscode({ ...booking, source: "airbnb" }, "0042")).toBe("0000042#");
    expect(suggestDoorPasscode({ ...booking, source: "airbnb" })).toBe("");
    expect(suggestDoorPasscode({ ...booking, source: "airbnb" }, "12345")).toBe("");
  });

  it("nominates the direct phone's last four digits, preserving zeros and ignoring stay date", () => {
    expect(suggestDoorPasscode({ ...booking, contactInfo: "+63 917 123 4567" })).toBe("0004567#");
    expect(suggestDoorPasscode({ ...booking, contactInfo: "(0917) 123-0042", checkIn: "2026-10-21" })).toBe("0000042#");
    for (const contactInfo of ["", "guest1234@example.com", "1234", "0917***0042", "09171230042 ext 4"]) {
      expect(suggestDoorPasscode({ ...booking, contactInfo })).toBe("");
    }
  });
});
