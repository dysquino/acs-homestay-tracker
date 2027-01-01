import { directPhonePin } from "./phone-passcode";
import { formatDate } from "./format";
import type { Booking } from "./types";
import type { TuyaAccessData } from "./tuya-access-types";

export const MESSAGE_VARIABLES = [
  "guest_name",
  "check_in",
  "check_in_time",
  "check_out",
  "check_out_time",
  "wifi_name",
  "wifi_password",
  "door_passcode",
  "host_signature",
] as const;

export type MessageVariable = (typeof MESSAGE_VARIABLES)[number];

export type GuestMessageTemplate = {
  id: string;
  name: string;
  body: string;
  sortOrder: number;
};

export type StayPreparationData = {
  doorPasscodes: Record<string, string>;
  tuya?: TuyaAccessData;
  suggestedPasscodeSuffixes: Record<string, string>;
  wifiName: string;
  wifiPassword: string;
  checkInTime: string;
  checkOutTime: string;
  hostSignature: string;
  templates: GuestMessageTemplate[];
};

export type MessageVariables = Record<MessageVariable, string>;

/** Drafts may preview a nominated code without inserting admin warnings into
 * guest-facing text. The UI shows pending warnings separately; the verified
 * doorPasscodes map remains the only input for the verified copy action. */
export function previewDoorPasscode(verified: string, nominated?: string | null): string {
  return verified || nominated || "";
}

export function containsDoorPasscodeVariable(body: string): boolean {
  return /\{\{\s*door_passcode\s*\}\}/i.test(body);
}

export function messageVariables(
  booking: Booking,
  wifiName: string,
  wifiPassword: string,
  doorPasscode: string,
  checkInTime: string,
  checkOutTime: string,
  hostSignature: string,
): MessageVariables {
  return {
    guest_name: booking.guestName,
    check_in: formatDate(booking.checkIn),
    check_in_time: checkInTime || "[add check-in time]",
    check_out: formatDate(booking.checkOut),
    check_out_time: checkOutTime || "[add check-out time]",
    wifi_name: wifiName || "[add Wi-Fi name]",
    wifi_password: wifiPassword || "[add Wi-Fi password]",
    door_passcode: doorPasscode || "[add door passcode]",
    host_signature: hostSignature || "[add host signature]",
  };
}

/** A manual nomination based on a validated contact; saving still requires
 * the owner's confirmation of the actual lock code. */
export function suggestDoorPasscode(booking: Booking, importedSuffix?: string): string {
  // Airbnb suggestions need explicit review. If the export lacked Contact,
  // leave the input empty rather than inventing an Airbnb guest code.
  if (booking.source === "airbnb") return importedSuffix && /^\d{4}$/.test(importedSuffix) ? `000${importedSuffix}#` : "";
  const pin = directPhonePin(booking.contactInfo);
  return pin ? `${pin}#` : "";
}

export function renderGuestMessage(body: string, variables: MessageVariables): string {
  return body.replace(/{{\s*([a-z_]+)\s*}}/gi, (token, name: string) => {
    const key = name.toLowerCase() as MessageVariable;
    return key in variables ? variables[key] : token;
  });
}
