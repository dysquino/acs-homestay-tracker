/** Property time is always Manila, independent of the browser/server timezone. */
const MINUTE = 60_000;
export const DEFAULT_ACCESS_BUFFERS = { earlyMinutes: 30, lateMinutes: 30, cleaningMinutes: 60 };
export type AccessBuffers = typeof DEFAULT_ACCESS_BUFFERS;
export type StayWindowInput = { id: string; checkIn: string; checkOut: string; earlyMinutes?: number | null; lateMinutes?: number | null; unmanaged?: boolean; approvedWarnings?:string[] };
export type AccessWindow = { start: Date; end: Date; standardStart: Date; standardEnd: Date; turnoverBefore: boolean; turnoverAfter: boolean; cleaningMinutes: number };
export type AccessWarning = {key:string;bookingIds:[string,string];kind:"overlap"|"cleaning"|"unverified";firstEnd:string;secondStart:string;minutes:number;approved:boolean};
export type AccessPlan = { ok: true; window: AccessWindow; warnings?:AccessWarning[] } | { ok: false; reason: string; window?:AccessWindow; warnings?:AccessWarning[] };
export type OverrideWarning = {key:string;message:string};
export type OverrideResult = {status:"saved"} | {status:"warning";warnings:OverrideWarning[];token:string} | {status:"blocked";message:string};

/** Approvals bind to both exact booking windows and the cleaning threshold,
 * never to a broad bypass or guest name. */
export function pairWarningKey(aId:string,a:{start:Date;end:Date},bId:string,b:{start:Date;end:Date},gap:number,kind:AccessWarning["kind"]="overlap"){
  const windows=[[aId,a.start.toISOString(),a.end.toISOString()],[bId,b.start.toISOString(),b.end.toISOString()]].sort((x,y)=>x[0].localeCompare(y[0]));
  return JSON.stringify(["booking",kind,gap,windows]);
}
export function remoteWarningKey(bookingId:string,start:Date,end:Date,remoteId:string,name:string,remoteStart:Date,remoteEnd:Date,gap:number){return JSON.stringify(["remote",bookingId,start.toISOString(),end.toISOString(),remoteId,name,remoteStart.toISOString(),remoteEnd.toISOString(),gap]);}
export function accessGap(a:{start:Date;end:Date},b:{start:Date;end:Date}) {const [first,second]=a.start<=b.start?[a,b]:[b,a];return (second.start.getTime()-first.end.getTime())/MINUTE;}

export function parsePropertyTime(value: string): string {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(value.trim());
  if (!m) throw new Error("Invalid property check-in or checkout time");
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  if (minute > 59 || (m[3] ? hour < 1 || hour > 12 : hour > 23)) throw new Error("Invalid property time");
  if (m[3]) hour = hour % 12 + (m[3].toUpperCase() === "PM" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
function at(date: string, time: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid stay date");
  const instant = new Date(`${date}T${parsePropertyTime(time)}:00+08:00`);
  if (!Number.isFinite(instant.getTime())) throw new Error("Invalid stay date");
  return instant;
}
export function validateBuffer(value: unknown, maximum = 720): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > maximum) {
    throw new Error("Access buffers must be whole minutes within the allowed range.");
  }
  return value;
}

type OverrideSide = "early" | "late";
const DAY_MINUTES = 24 * 60;
function clockMinutes(value: string) {
  const [hours, minutes] = parsePropertyTime(value).split(":").map(Number);
  return hours * 60 + minutes;
}

/** Convert the selected Manila wall-clock time into the existing offset.
 * Only the preceding/following 12 hours are supported, including midnight. */
export function accessOverrideMinutes(time: string | null, standardTime: string, side: OverrideSide): number | null {
  if (time === null || time === "") return null;
  if (typeof time !== "string" || !/^\d{2}:\d{2}$/.test(time)) throw new Error("Select a valid Manila time.");
  const standard = clockMinutes(standardTime), chosen = clockMinutes(time);
  const delta = side === "early" ? standard - chosen : chosen - standard;
  return validateBuffer((delta + DAY_MINUTES) % DAY_MINUTES);
}

export function accessOverrideTime(minutes: number | null | undefined, standardTime: string, side: OverrideSide): string {
  if (minutes == null) return "";
  const value = (clockMinutes(standardTime) + (side === "early" ? -1 : 1) * validateBuffer(minutes) + DAY_MINUTES) % DAY_MINUTES;
  return `${String(Math.floor(value / 60)).padStart(2,"0")}:${String(value % 60).padStart(2,"0")}`;
}

export function accessOverrideDay(time: string, standardTime: string, side: OverrideSide): string {
  const minutes = accessOverrideMinutes(time, standardTime, side);
  if (minutes === null) return "";
  const absolute = clockMinutes(standardTime) + (side === "early" ? -1 : 1) * minutes;
  return absolute < 0 ? "Previous day" : absolute >= DAY_MINUTES ? "Following day" : "";
}

/** The editor displays the actual configured Manila time even when its
 * underlying mode remains automatic. Only a deliberate edit becomes fixed. */
export type AccessTimeDraft = {time:string;automatic:boolean};
export function effectiveAccessTime(iso:string|null|undefined,standardTime:string):string {
  if(iso){const instant=new Date(iso);if(Number.isFinite(+instant))return new Date(+instant+8*60*60_000).toISOString().slice(11,16);}
  return parsePropertyTime(standardTime);
}
export function accessTimeDraft(actual:string|null|undefined,minutes:number|null|undefined,standardTime:string,side:OverrideSide):AccessTimeDraft {
  return {time:minutes==null?effectiveAccessTime(actual,standardTime):accessOverrideTime(minutes,standardTime,side),automatic:minutes==null};
}
export function timeDraftOverride(draft:AccessTimeDraft,standardTime:string,side:OverrideSide):string|null {
  if(draft.automatic)return null;
  if(!draft.time)throw Error("Choose a time or use automatic timing.");
  accessOverrideMinutes(draft.time,standardTime,side);return draft.time;
}
/** Automatic buffers are used on known adjacent stays only when the requested
 * defaults leave a safe turnover. Manual conflicts are precise warnings, and
 * only an explicit approval for those exact windows permits a conflict. */
export function planAccessWindows(
  stays: StayWindowInput[], checkInTime: string, checkOutTime: string,
  buffers: AccessBuffers, calendarHealthy = true,
): Map<string, AccessPlan> {
  const plans = new Map<string, AccessPlan>();
  const windows = new Map<string, AccessWindow>();
  const warnings = new Map<string,AccessWarning[]>();
  const hard = new Map<string,string>();
  validateBuffer(buffers.earlyMinutes); validateBuffer(buffers.lateMinutes); validateBuffer(buffers.cleaningMinutes);
  const ordered = [...stays].sort((a, b) => a.checkIn.localeCompare(b.checkIn)||a.id.localeCompare(b.id));
  const explicit=(v:number|null|undefined)=>v!=null;
  // Existing larger defaults may not fit a same-day gap. If neither side is
  // manually set, drop both automatic grace periods rather than overlap.
  const standardGap=(at("2099-01-01",checkInTime).getTime()-at("2099-01-01",checkOutTime).getTime())/MINUTE;
  const fallbackAuto=standardGap-buffers.earlyMinutes-buffers.lateMinutes<buffers.cleaningMinutes;
  for (const s of ordered) {
    const before = ordered.filter((o) => o.id !== s.id && o.checkOut === s.checkIn);
    const after = ordered.filter((o) => o.id !== s.id && o.checkIn === s.checkOut);
    if (ordered.some(o=>o.id!==s.id&&o.checkIn<s.checkOut&&s.checkIn<o.checkOut)) {hard.set(s.id,"Overlapping reservation or blocked dates; review access manually.");continue;}
    const standardStart=at(s.checkIn,checkInTime),standardEnd=at(s.checkOut,checkOutTime);
    const autoEarly=calendarHealthy&&!before.some(o=>o.unmanaged)&&!(fallbackAuto&&before.some(o=>!explicit(o.lateMinutes)))?buffers.earlyMinutes:0;
    const autoLate=calendarHealthy&&!after.some(o=>o.unmanaged)&&!(fallbackAuto&&after.some(o=>!explicit(o.earlyMinutes)))?buffers.lateMinutes:0;
    const early=s.unmanaged?0:s.earlyMinutes??autoEarly,late=s.unmanaged?0:s.lateMinutes??autoLate;
    validateBuffer(early);validateBuffer(late);
    if(!calendarHealthy&&(early||late)){hard.set(s.id,"The calendar is unavailable; cannot verify nearby access windows.");continue;}
    const window={start:new Date(+standardStart-early*MINUTE),end:new Date(+standardEnd+late*MINUTE),standardStart,standardEnd,turnoverBefore:before.length>0,turnoverAfter:after.length>0,cleaningMinutes:buffers.cleaningMinutes};
    if(window.end<=window.start){hard.set(s.id,"Invalid access window.");continue;}
    windows.set(s.id,window);
  }
  function warn(a:StayWindowInput,b:StayWindowInput,aw:AccessWindow,bw:AccessWindow,kind:AccessWarning["kind"],minutes:number){
    const key=pairWarningKey(a.id,aw,b.id,bw,buffers.cleaningMinutes,kind);
    const approved=(!a.unmanaged&&(a.approvedWarnings??[]).includes(key))||(!b.unmanaged&&(b.approvedWarnings??[]).includes(key));
    const w:AccessWarning={key,bookingIds:[a.id,b.id],kind,firstEnd:aw.end.toISOString(),secondStart:bw.start.toISOString(),minutes:Math.ceil(minutes),approved};
    for(const id of [a.id,b.id])warnings.set(id,[...(warnings.get(id)??[]),w]);
  }
  for(let i=0;i<ordered.length;i++)for(let j=i+1;j<ordered.length;j++){
    const a=ordered[i],b=ordered[j],aw=windows.get(a.id),bw=windows.get(b.id);
    if(!aw||!bw){if(a.checkOut===b.checkIn){if(aw)hard.set(a.id,"Adjacent access window requires review.");if(bw)hard.set(b.id,"Adjacent access window requires review.");}continue;}
    const manual=(!a.unmanaged&&explicit(a.lateMinutes))||(!b.unmanaged&&explicit(b.earlyMinutes));
    const delta=(+bw.start-+aw.end)/MINUTE;
    if(a.checkOut===b.checkIn&&((a.unmanaged&&!b.unmanaged&&(b.earlyMinutes??0)>0)||(b.unmanaged&&!a.unmanaged&&(a.lateMinutes??0)>0)))warn(a,b,aw,bw,"unverified",0);
    if(delta<buffers.cleaningMinutes){
      if(manual)warn(a,b,aw,bw,delta<0?"overlap":"cleaning",delta<0?-delta:delta);
      else {const reason="Automatic guest access overlaps or leaves too little turnover time.";hard.set(a.id,reason);hard.set(b.id,reason);}
    }
  }
  for(const stay of ordered){const window=windows.get(stay.id),w=warnings.get(stay.id)??[];const reason=hard.get(stay.id);if(reason||!window)plans.set(stay.id,{ok:false,reason:reason??"Invalid access window."});else if(w.some(x=>!x.approved))plans.set(stay.id,{ok:false,reason:"Manual access overlaps or leaves too little turnover time; admin approval required.",window,warnings:w});else plans.set(stay.id,{ok:true,window,warnings:w});}
  return plans;
}
export function formatAccessTime(iso: string) {
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}
