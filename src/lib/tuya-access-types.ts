import type { AccessBuffers } from "./tuya-access-window";
export type TuyaAccessView = {
  status: string;
  startAt: string | null;
  endAt: string | null;
  verifiedAt: string | null;
  earlyMinutes: number | null;
  lateMinutes: number | null;
  reason: string | null;
};
export type TuyaAccessData = {
  configured: boolean;
  credentialsReady: boolean;
  enabled: boolean;
  buffers: AccessBuffers;
  stays: Record<string, TuyaAccessView>;
};
