/** Accept a full phone number, not an email, extension, masked number or short code. */
export function normalizePhoneContact(contact: string): string | undefined {
  const value = contact.trim();
  if (!/^\+?[\d\s().-]+$/.test(value)) return undefined;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? (value.startsWith("+") ? "+" : "") + digits : undefined;
}

export function phonePasscodeSuffix(contact: string): string | undefined {
  return normalizePhoneContact(contact)?.slice(-4);
}

/** Owner-approved memorable PIN for direct bookings, excluding keypad terminator. */
export function directPhonePin(contact: string): string | undefined {
  const suffix = phonePasscodeSuffix(contact);
  return suffix ? `000${suffix}` : undefined;
}
