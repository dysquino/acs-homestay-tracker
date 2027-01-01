/** Shared display model; no credentials or encrypted material cross this boundary. */
export type DoorCodeSource = "booking" | "standalone" | "tuya";
export type DoorCodeEntry = {
  key: string; version: string; name: string; passwordName: string; source: DoorCodeSource;
  bookingId: string | null; bookingName: string | null; pin: string | null;
  startAt: string | null; endAt: string | null; status: string; reason: string | null;
  canEdit: boolean; canDelete: boolean; canReissue:boolean; canAdjustWindow: boolean;
  earlyMinutes: number | null; lateMinutes: number | null;
};
export type DoorCodeInventory = {
  connected: boolean; writable: boolean; remoteAvailable: boolean; entries: DoorCodeEntry[];
  checkInTime: string; checkOutTime: string;
};
export type DoorCodeInput = { name: string; pin:string; start:string; end:string; confirmed:boolean };
export function manilaLocalInput(iso: string | null):string {
  if(!iso)return "";
  const date=new Date(iso);
  return Number.isFinite(+date)?new Date(+date+8*60*60_000).toISOString().slice(0,16):"";
}
export function parseManilaLocal(value:string):Date {
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))throw new Error("Choose a valid Manila date and time.");
  const date=new Date(`${value}:00+08:00`);
  if(!Number.isFinite(+date)||manilaLocalInput(date.toISOString())!==value)throw new Error("Choose a valid Manila date and time.");
  return date;
}
export function doorCodeLabel(status:string){
  const labels:Record<string,string>={QUEUED:"Queued",CREATING:"Creating",SYNCING:"Waiting for lock",EDITING:"Edit pending",EDIT_SYNCING:"Waiting for lock",CONFIRMED:"Verified",SCHEDULED:"Scheduled",IN_USE:"In use",REVIEW:"Needs review",CHECK_REQUIRED:"Needs verification",REVOKING:"Revocation pending",REVOKED:"Revoked",EXPIRED:"Expired",UNKNOWN:"Unknown"};
  return labels[status]??"Needs review";
}
