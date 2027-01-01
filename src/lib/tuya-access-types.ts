import type { AccessBuffers } from "./tuya-access-window";
export type TuyaAccessView = {
  status: string;
  startAt: string | null;
  endAt: string | null;
  verifiedAt: string | null;
  earlyMinutes: number | null;
  lateMinutes: number | null;
  reason: string | null;
  passwordName: string;
  nominatedPasscode: string | null;
};
export type TuyaAccessData = {
  configured: boolean;
  credentialsReady: boolean;
  setupAvailable: boolean;
  hasSavedConnection: boolean;
  testedAt: string | null;
  deviceLabel: string | null;
  emergencyDisabled: boolean;
  schedulerReady: boolean;
  credentialError: boolean;
  enabled: boolean;
  buffers: AccessBuffers;
  stays: Record<string, TuyaAccessView>;
};
