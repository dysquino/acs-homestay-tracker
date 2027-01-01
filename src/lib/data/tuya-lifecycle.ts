import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { after } from "next/server";
import type { Prisma, TuyaStayAccess } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { directPhonePin } from "@/lib/phone-passcode";
import { homestayToday } from "@/lib/booking-link";
import { generatePin, openPin, sealPin, TuyaClient, TuyaNotSent, TuyaRejected, tuyaEnabled, type RemotePassword, type TuyaConfig } from "@/lib/tuya-client";
import { DEFAULT_ACCESS_BUFFERS, planAccessWindows, accessGap, pairWarningKey, remoteWarningKey, formatAccessTime, type AccessPlan, type StayWindowInput, type OverrideWarning } from "@/lib/tuya-access-window";
import type { TuyaAccessData } from "@/lib/tuya-access-types";
import { ValidationError } from "@/lib/validation";
import { dateToISO } from "./mappers";
import { airbnbBlocks } from "./airbnb-calendar";
import { connectionSummary, getRuntimeTuyaConfig, productionConfigAllowed, selectKeySource } from "./tuya-config";

const LEASE = "single-lock";
const STOPPED = ["REVOKED", "EXPIRED"];
const HOUR = 3_600_000;
const LEASE_MS = 5 * 60_000;
export const tuyaInstalled = () => (productionConfigAllowed() && !!selectKeySource()) || process.env.TUYA_LOCK_INSTALLED === "true" || tuyaEnabled();
export function requireActiveAccessConfirmation(confirmed:boolean) {
  if(confirmed!==true)throw new ValidationError("Confirm the change to the active guest's door access first.");
}

/** No booking/date changes may race a Tuya mutation. The durable lease is
 * held across network operations and released using its unique token. The
 * worker has a 60s application budget, far shorter than lease expiry. */
export async function withTuyaLease<T>(fn: () => Promise<T>): Promise<T> {
  if (!tuyaInstalled()) return fn();
  const token = randomUUID(), now = new Date();
  await prisma.tuyaAccessLease.createMany({ data: [{ id: LEASE, token: "", expiresAt: new Date(0) }], skipDuplicates: true });
  const claim = await prisma.tuyaAccessLease.updateMany({ where: { id: LEASE, expiresAt: { lte: now } }, data: { token, expiresAt: new Date(now.getTime()+LEASE_MS) } });
  if (claim.count !== 1) throw new ValidationError("Door access is syncing. Please retry in a moment.");
  try { return await fn(); }
  finally { await prisma.tuyaAccessLease.updateMany({ where: { id: LEASE, token }, data: { expiresAt: new Date(0), token: "" } }); }
}

async function event(bookingId: string, action: string, detail?: string) {
  await prisma.tuyaAccessEvent.create({ data: { bookingId, action, detail } });
}
async function transition(row: TuyaStayAccess, status: string, data: Prisma.TuyaStayAccessUpdateInput = {}, reason?: string) {
  const next = await prisma.tuyaStayAccess.update({ where: { bookingId: row.bookingId }, data: { ...data, status, lastError: reason ?? null } });
  if (status !== row.status || reason !== (row.lastError ?? undefined)) await event(row.bookingId, status, reason);
  return next;
}

/** Guest-readable, stable, unique label for recovery after a lost response.
 * Only the guest name and an opaque booking suffix are sent to Tuya. */
export function guestPasswordName(guestName: string, bookingId: string) {
  const name = Array.from(guestName.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim() || "Guest").slice(0, 40).join("").trim();
  const suffix = createHash("sha256").update(bookingId).digest("hex").slice(0,16);
  return `${name}-${suffix}`;
}

export async function enqueueTuyaAccess(tx: Prisma.TransactionClient, booking: { id: string; checkOut: Date; guestName: string }, manual = false) {
  if (!tuyaInstalled()) return;
  const cfg=await getRuntimeTuyaConfig(false,tx);
  if(!cfg)return;
  const deviceId=cfg.deviceId;
  if (!deviceId || (!manual && dateToISO(booking.checkOut) <= homestayToday())) return;
  const prep = await tx.stayPreparation.findUnique({ where: { bookingId: booking.id }, select: { doorPasscode: true } });
  if (prep?.doorPasscode.trim()) return; // never auto-replace a previously saved manual credential
  const existing = await tx.tuyaStayAccess.findUnique({ where: { bookingId: booking.id } });
  if (existing) return;
  const remoteName = guestPasswordName(booking.guestName, booking.id);
  await tx.tuyaStayAccess.create({ data: { bookingId: booking.id, deviceId, remoteName } });
  await tx.tuyaAccessEvent.create({ data: { bookingId: booking.id, action: "QUEUED" } });
}

/** Hide potentially stale managed codes immediately after a calendar change. */
export async function invalidateTuyaWindows(tx: Prisma.TransactionClient) {
  if (!tuyaInstalled()) return;
  await tx.tuyaStayAccess.updateMany({ where: { isStandalone:false, status: "CONFIRMED", endAt: { gt: new Date() } }, data: { status: "CHECK_REQUIRED" } });
}
export function requestTuyaSync() {
  if (!tuyaInstalled()) return;
  // Commit booking first. A durable queue survives failed background work.
  after(async () => { try { await syncTuyaAccess(); } catch { /* retry via cron; never leak payloads */ } });
}

export async function loadTuyaPlans(candidate?:{bookingId:string;earlyMinutes:number|null;lateMinutes:number|null;approvedWarnings:string[]}): Promise<Map<string, AccessPlan>> {
  const [bookings, access, settings, property, calendar, blocks] = await Promise.all([
    prisma.booking.findMany({ select: { id: true, checkIn: true, checkOut: true } }),
    prisma.tuyaStayAccess.findMany({ select: { bookingId: true, earlyMinutes: true, lateMinutes: true, status: true, approvedWarnings:true } }),
    prisma.tuyaAccessSettings.findUnique({ where: { id: "default" } }),
    prisma.homestaySettings.findUnique({ where: { id: "default" }, select: { checkInTime: true, checkOutTime: true } }),
    airbnbBlocks(),
    prisma.dateBlock.findMany({ select: { id: true, startDate: true, endDate: true } }),
  ]);
  const byId = new Map(access.map(a => [a.bookingId, a]));
  const stays: StayWindowInput[] = bookings.map(b => {
    const a = byId.get(b.id);const proposed=candidate?.bookingId===b.id?candidate:a;
    return { id: b.id, checkIn: dateToISO(b.checkIn), checkOut: dateToISO(b.checkOut), earlyMinutes: proposed?.earlyMinutes, lateMinutes: proposed?.lateMinutes,approvedWarnings:proposed?.approvedWarnings,
      unmanaged: !a || STOPPED.includes(a.status) || a.status === "REVOKING" };
  });
  for (const [i,b] of [...calendar.blocks,...calendar.finished.filter(r=>r.checkOut>=homestayToday())].entries()) stays.push({ id: `ical:${b.code??`${b.checkIn}:${b.checkOut}:${i}`}`, checkIn: b.checkIn, checkOut: b.checkOut, unmanaged: true });
  for (const b of blocks) stays.push({ id: `blocked:${b.id}`, checkIn: dateToISO(b.startDate), checkOut: dateToISO(b.endDate), unmanaged: true });
  return planAccessWindows(stays, property?.checkInTime ?? "2:00 PM", property?.checkOutTime ?? "11:00 AM",
    settings ?? DEFAULT_ACCESS_BUFFERS, calendar.status.enabled && !!calendar.status.fetchedAt && !calendar.status.error);
}

export const idOf = (p: RemotePassword) => { const id = p.id ?? p.password_id; return typeof id === "number" && !Number.isSafeInteger(id) ? "" : /^\d+$/.test(String(id ?? "")) ? String(id) : ""; };
export function remoteMatches(p: RemotePassword, row: Pick<TuyaStayAccess, "remoteName" | "remoteId">) {
  return p.name === row.remoteName && (!!idOf(p) && (!row.remoteId || idOf(p) === row.remoteId));
}
export function remoteConfirmed(p: RemotePassword, start: Date, end: Date) {
  // Wi-Fi: 2 = sent; if delivery_status is returned it must also be 2.
  return p.phase === 2 && (p.delivery_status === undefined || p.delivery_status === 2) &&
    p.effective_time === Math.floor(start.getTime()/1000) && p.invalid_time === Math.floor(end.getTime()/1000);
}
export function remoteOverlaps(p: RemotePassword, start: Date, end: Date, ownId?: string | null, gapMinutes = 0) {
  if (idOf(p) === ownId || p.phase === 0) return false;
  if (typeof p.effective_time !== "number" || typeof p.invalid_time !== "number") return true; // fail closed
  return p.effective_time < end.getTime()/1000 + gapMinutes*60 && p.invalid_time > start.getTime()/1000 - gapMinutes*60;
}

/** Exact remote conflicts can be acknowledged only for a deliberate manual
 * override. Unknown/malformed remote identity or times cannot be approved. */
type ConflictOwner=Pick<TuyaStayAccess,"bookingId"|"earlyMinutes"|"lateMinutes"|"approvedWarnings">;
export async function guestRemoteWarnings(list:RemotePassword[],start:Date,end:Date,ownId:string|null,gap:number,deviceId:string,owner?:ConflictOwner,planKeys:string[]=[]):Promise<Array<OverrideWarning&{approved:boolean}>>{
  if(!list.length)return [];
  const records=await prisma.tuyaStayAccess.findMany({where:{deviceId,remoteId:{not:null}},select:{bookingId:true,isStandalone:true,remoteId:true,remoteName:true,pendingName:true,earlyMinutes:true,lateMinutes:true,approvedWarnings:true}});
  const warnings:Array<OverrideWarning&{approved:boolean}>=[];
  const window={start,end};
  for(const p of list){
    const remoteId=idOf(p);const other=records.find(r=>r.remoteId===remoteId&&(r.remoteName===p.name||r.pendingName===p.name));
    const required=other?.isStandalone?0:gap;
    if(!remoteOverlaps(p,start,end,ownId,required))continue;
    const rs=new Date((p.effective_time??NaN)*1000),re=new Date((p.invalid_time??NaN)*1000);
    if(!remoteId||typeof p.name!=="string"||!p.name||!Number.isFinite(+rs)||!Number.isFinite(+re)||re<=rs)throw new ValidationError("A lock credential has unknown identity or validity. Review it in Tuya before changing access.");
    const remoteWindow={start:rs,end:re},delta=accessGap(window,remoteWindow),kind=delta<0?"overlap":"cleaning";
    const pair=owner&&other&&!other.isStandalone?pairWarningKey(owner.bookingId,window,other.bookingId,remoteWindow,gap,kind):null;
    const manual=!!owner&&(owner.earlyMinutes!=null||owner.lateMinutes!=null),otherManual=!!other&&(other.earlyMinutes!=null||other.lateMinutes!=null);
    const pairApproved=!!pair&&(manual||otherManual)&&((owner?.approvedWarnings??[]).includes(pair)||(other?.approvedWarnings??[]).includes(pair));
    const remoteKey=remoteWarningKey(owner?.bookingId??"",start,end,remoteId,p.name,rs,re,required);
    const approved=pairApproved||(manual&&(owner?.approvedWarnings??[]).includes(remoteKey));
    const key=pair&&(pairApproved||planKeys.includes(pair))?pair:remoteKey;
    const remoteLabel=p.name.replace(/-[0-9a-f]{16}$/,"");
    const period=`${formatAccessTime(rs.toISOString())} – ${formatAccessTime(re.toISOString())}`;
    const overlapMinutes=Math.ceil(Math.min(+end,+re)-Math.max(+start,+rs))/60_000;
    const message=delta<0?`${remoteLabel} (${period}) overlaps this access window by ${Math.ceil(overlapMinutes)} min. Both PINs could open the lock at the same time.`:`${remoteLabel} (${period}) leaves only ${Math.floor(delta)} min between access windows (usual cleaning gap: ${required} min).`;
    warnings.push({key,message,approved});
  }
  return warnings;
}
export async function guestRemoteConflict(list:RemotePassword[],start:Date,end:Date,ownId:string|null,gap:number,deviceId:string,owner?:ConflictOwner){return (await guestRemoteWarnings(list,start,end,ownId,gap,deviceId,owner)).some(w=>!w.approved);}
const clearPending = {pendingName:null,pendingPinCipher:null,pendingStartAt:null,pendingEndAt:null};
function matchesRevocation(remote:RemotePassword,row:TuyaStayAccess) {
  return remoteMatches(remote,row) || (!!row.remoteId && !!row.pendingName && remoteMatches(remote,{remoteId:row.remoteId,remoteName:row.pendingName}));
}
export async function revokeLocked(row: TuyaStayAccess, client: TuyaClient) {
  if (STOPPED.includes(row.status)) return true;
  let remoteId = row.remoteId;
  if (!remoteId) {
    if (row.status === "QUEUED" && !row.pinCipher) {
      await transition(row, "REVOKED", { pinCipher: null }); return true;
    }
    const matches = (await client.list()).filter(p => remoteMatches(p, row));
    if (matches.length !== 1) { await transition(row, "REVOKING", {}, "Cannot verify whether an earlier creation reached the lock. Check Tuya manually."); return false; }
    remoteId = idOf(matches[0]);
    row = await transition(row, "REVOKING", { remoteId });
  }
  const p = await client.get(remoteId);
  if (!matchesRevocation(p, row)) throw new Error("Unexpected credential identity");
  if (p.phase === 0) { await transition(row, "REVOKED", { pinCipher: null, verifiedAt: new Date(), ...clearPending }); return true; }
  row = await transition(row, "REVOKING");
  if (p.phase !== 3) {
    const result = await client.revoke(remoteId);
    if (result !== true) throw new Error("Revocation not accepted");
  }
  // A deletion request is not sufficient: verify the lock reports deleted.
  const verified = await client.get(remoteId);
  if (matchesRevocation(verified, row) && verified.phase === 0) {
    await transition(row, "REVOKED", { pinCipher: null, verifiedAt: new Date(), ...clearPending }); return true;
  }
  await transition(row, "REVOKING", {}, "Tuya has not confirmed revocation. Booking kept; retry after sync.");
  return false;
}

export async function revokeBeforeBookingDelete(bookingId: string, activeConfirmed?: boolean) {
  const row = await prisma.tuyaStayAccess.findUnique({ where: { bookingId } });
  if (!row || STOPPED.includes(row.status)) return;
  const now = Date.now();
  const booking = await prisma.booking.findUnique({where:{id:bookingId},select:{checkIn:true,checkOut:true}});
  const today=homestayToday();
  if ((row.startAt && row.endAt && +row.startAt <= now && +row.endAt > now) || (booking && dateToISO(booking.checkIn)<=today && dateToISO(booking.checkOut)>=today)) requireActiveAccessConfirmation(activeConfirmed===true);
  if (!row.remoteId && !row.pinCipher && row.status === "QUEUED") {
    await transition(row, "REVOKED"); return;
  }
  const cfg = await getRuntimeTuyaConfig();
  if (!cfg || cfg.deviceId !== row.deviceId) throw new ValidationError("Tuya must be configured to verify revocation; booking was not deleted.");
  try {
    if (await revokeLocked(row, new TuyaClient(cfg))) return;
  } catch {
    await transition(row, "REVOKING", {}, "Tuya revocation is unverified. Booking kept.");
  }
  throw new ValidationError("Passcode revocation is not verified. Booking was kept; retry after Tuya syncs.");
}

/** Only a new revision label plus the exact ID/window proves a modification.
 * Lost responses are reconciled by reading, not blindly resubmitting a write. */
export async function reconcilePendingEdit(row:TuyaStayAccess,client:TuyaClient,plans?:Map<string,AccessPlan>) {
  if(!row.remoteId||!row.pendingName||!row.pendingPinCipher||!row.pendingStartAt||!row.pendingEndAt) {
    await transition(row,"REVIEW",{},"Passcode change metadata is incomplete.");return;
  }
  const remote=await client.get(row.remoteId);
  if(!matchesRevocation(remote,row)||remote.phase===0||remote.phase===3||[3,4,5,6].includes(remote.delivery_status??0)) {
    await transition(row,"REVIEW",{},"Tuya did not verify the passcode edit. Review the exact record in the app.");return;
  }
  if(remote.name===row.pendingName&&remoteConfirmed(remote,row.pendingStartAt,row.pendingEndAt)) {
    const plan=plans?.get(row.bookingId);
    const safe=!plans||(row.isStandalone?![...plans.values()].some(p=>p.ok&&p.window.start<row.pendingEndAt!&&p.window.end>row.pendingStartAt!):!!plan?.ok&&row.pendingStartAt>=plan.window.start&&+row.pendingEndAt===+plan.window.end);
    await transition(row,safe?"CONFIRMED":"CHECK_REQUIRED",{remoteName:row.pendingName,pinCipher:row.pendingPinCipher,startAt:row.pendingStartAt,endAt:row.pendingEndAt,verifiedAt:new Date(),...clearPending},safe?undefined:"The booking access plan changed; review before sharing.");return;
  }
  const accepted=remote.name===row.pendingName&&remote.effective_time===Math.floor(+row.pendingStartAt/1000)&&remote.invalid_time===Math.floor(+row.pendingEndAt/1000);
  await transition(row,accepted?"EDIT_SYNCING":"EDITING",{},"Waiting for Tuya to confirm the changed credential. No duplicate edit will be submitted.");
}
export async function stagePasscodeEdit(row:TuyaStayAccess,client:TuyaClient,cfg:TuyaConfig,name:string,pin:string,start:Date,end:Date) {
  if(row.pendingName||!row.remoteId||["REVOKED","EXPIRED","REVOKING"].includes(row.status))throw new ValidationError("This credential cannot be edited until its current operation is resolved.");
  const remote=await client.get(row.remoteId);
  if(!remoteMatches(remote,row)||![1,2].includes(remote.phase??-1)||[3,4,5,6].includes(remote.delivery_status??0)||!row.startAt||!row.endAt||remote.effective_time!==Math.floor(+row.startAt/1000)||remote.invalid_time!==Math.floor(+row.endAt/1000))throw new ValidationError("The exact current lock credential and validity window could not be verified. Refresh before editing.");
  const pendingName=guestPasswordName(name,`${row.bookingId}:${randomUUID()}`);
  row=await transition(row,"EDITING",{pendingName,pendingPinCipher:sealPin(pin,cfg.pinKey,row.bookingId),pendingStartAt:start,pendingEndAt:end});
  try {
    const accepted=await client.modify(row.remoteId!,pendingName,pin,start,end);
    if(accepted!==true){await transition(row,"REVIEW",{},"Tuya did not accept the edit; verify before trying again.");return;}
    await reconcilePendingEdit(row,client);
  } catch { await transition(row,"EDITING",{},"Edit outcome is uncertain. Refresh without resubmitting."); }
}

export async function reconcileStandalone(row:TuyaStayAccess,client:TuyaClient,now:Date,plans:Map<string,AccessPlan>) {
  if(!row.startAt||!row.endAt){await transition(row,"REVIEW",{},"Credential validity window is missing.");return;}
  if(!row.remoteId){
    const matches=(await client.list()).filter(p=>remoteMatches(p,row)&&p.effective_time===Math.floor(+row.startAt!/1000)&&p.invalid_time===Math.floor(+row.endAt!/1000));
    if(matches.length!==1){await transition(row,"REVIEW",{},"Previous creation is uncertain. No duplicate code will be created.");return;}
    row=await transition(row,"SYNCING",{remoteId:idOf(matches[0])});
  }
  const remote=await client.get(row.remoteId!);
  if(!remoteMatches(remote,row)){await transition(row,"REVIEW",{},"Remote credential identity changed; review in Tuya.");return;}
  if(remote.phase===0){await transition(row,"REVOKED",{pinCipher:null,...clearPending,verifiedAt:new Date()});return;}
  if(remote.phase===3){await transition(row,"REVOKING",{},"Waiting for lock revocation.");return;}
  if([3,4,5,6].includes(remote.delivery_status??0)){await transition(row,"REVIEW",{},"Tuya reports failed or conflicting delivery.");return;}
  if(row.endAt!<=now&&remote.invalid_time===Math.floor(+row.endAt!/1000)){await transition(row,"EXPIRED",{pinCipher:null,...clearPending});return;}
  if([...plans.values()].some(p=>p.ok&&p.window.start<row.endAt!&&p.window.end>row.startAt!)){
    await transition(row,"REVIEW",{},"Standalone code overlaps a guest reservation. Review and revoke if appropriate.");return;
  }
  if(remoteConfirmed(remote,row.startAt!,row.endAt!))await transition(row,"CONFIRMED",{verifiedAt:new Date()});
  else await transition(row,"SYNCING",{},"Waiting for the lock to accept the passcode.");
}

export async function createStandaloneCredential(cfg:TuyaConfig,client:TuyaClient,name:string,pin:string,start:Date,end:Date) {
  const bookingId=`standalone:${randomUUID()}`;
  const row=await prisma.tuyaStayAccess.create({data:{bookingId,isStandalone:true,deviceId:cfg.deviceId,remoteName:guestPasswordName(name,bookingId),pinCipher:sealPin(pin,cfg.pinKey,bookingId),startAt:start,endAt:end,status:"CREATING"}});
  await event(bookingId,"MANUAL_CREATE");
  try {
    const remoteId=await client.create(row.remoteName,pin,start,end);
    await transition(row,"SYNCING",{remoteId});
  }catch(error){
    if(error instanceof TuyaNotSent)await transition(row,"REVOKED",{pinCipher:null},"Creation was not sent; create a new code if needed.");
    else await transition(row,"REVIEW",{},"Creation outcome is uncertain. Refresh instead of creating a duplicate.");
  }
  return bookingId;
}

async function syncOne(row: TuyaStayAccess, plan: AccessPlan | undefined, cfg: TuyaConfig, client: TuyaClient, now: Date, allPlans:Map<string,AccessPlan>) {
  if (row.deviceId !== cfg.deviceId) { await transition(row, "REVIEW", {}, "Configured lock changed; no remote action taken."); return; }
  if (row.status === "REVOKING") { await revokeLocked(row, client); return; }
  if (row.pendingName) { await reconcilePendingEdit(row,client,allPlans); return; }
  if (row.isStandalone) { await reconcileStandalone(row,client,now,allPlans); return; }
  if (!plan || !plan.ok) {
    await transition(row, "REVIEW", {}, plan?.ok === false ? plan.reason : "Booking is missing; review the linked access."); return;
  }
  const { window } = plan;
  if (window.end <= now) {
    // An expired window is not a substitute for verifying an active code was
    // deleted. Only expire when the expected end was unchanged / never sent.
    if ((!row.remoteId && !row.pinCipher) || (row.status === "CONFIRMED" && row.endAt && row.endAt <= now && row.endAt <= window.end)) {
      await transition(row, "EXPIRED", { pinCipher: null }); return;
    }
    await transition(row, "REVIEW", {}, "Remote access may outlast the changed stay; review immediately."); return;
  }
  let start = window.start;
  const end = window.end;
  if (start < now) {
    // Last-minute arrivals cannot be scheduled in the past. Once sent,
    // preserve the original effective time; never reset it at each recheck.
    start = row.startAt && row.startAt < now ? row.startAt : new Date(Math.ceil(now.getTime()/1000)*1000 + 30_000);
  }
  if (start >= end) { await transition(row, "REVIEW", {}, "Access window has ended or is too short."); return; }
  if (!row.remoteId && row.pinCipher) {
    // A POST may have succeeded before its response was lost. Recover only
    // by its unique label and exact requested times; never issue a second PIN.
    const matches = (await client.list()).filter(p => remoteMatches(p,row));
    if (matches.length !== 1 || !row.startAt || !row.endAt ||
      matches[0].effective_time !== Math.floor(+row.startAt/1000) || matches[0].invalid_time !== Math.floor(+row.endAt/1000)) {
      await transition(row, "REVIEW", {}, "Previous creation is uncertain. No duplicate password will be created."); return;
    }
    row = await transition(row, "SYNCING", { remoteId: idOf(matches[0]) });
  }
  const remoteList = await client.list();
  if (await guestRemoteConflict(remoteList,start,end,row.remoteId,window.cleaningMinutes,row.deviceId,row)) {
    await transition(row, "REVIEW", {}, "Another temporary lock code overlaps this window. Review in Tuya."); return;
  }
  if (!row.remoteId) {
    // Conservative capacity cap; never clear another guest’s password to make room.
    if (remoteList.filter(p => p.phase !== 0 && (p.invalid_time ?? Infinity) > +now/1000).length >= 10) {
      await transition(row,"QUEUED",{},"Lock capacity is full; queued for a later check."); return;
    }
    // Owner-approved phone-based PINs apply only to new direct booking
    // credentials. Never alter an already issued or ambiguous credential.
    const booking = await prisma.booking.findUnique({where:{id:row.bookingId},select:{source:true,contactInfo:true}});
    if (!booking) { await transition(row,"REVIEW",{},"Booking is missing; review linked access."); return; }
    const nominated = booking.source === "DIRECT" ? directPhonePin(booking.contactInfo) : undefined;
    let pin = generatePin();
    if (nominated) {
      // Do not reuse a known scheduled/live credential, including a lost
      // creation response. Tuya may also reject duplicates outside the tracker.
      const others = await prisma.tuyaStayAccess.findMany({where:{bookingId:{not:row.bookingId},deviceId:row.deviceId,status:{notIn:STOPPED},pinCipher:{not:null}},select:{bookingId:true,pinCipher:true}});
      const used = new Set(others.filter(other=>other.bookingId!==row.bookingId&&other.pinCipher).map(other=>openPin(other.pinCipher!,cfg.pinKey,other.bookingId)));
      if (!used.has(nominated)) pin=nominated;
      else while (used.has(pin)) pin=generatePin();
    }
    // Save intent BEFORE the external mutation, so a crash never retries blindly.
    row = await transition(row, "CREATING", { pinCipher: sealPin(pin,cfg.pinKey,row.bookingId), startAt: start, endAt: end });
    try {
      const remoteId = await client.create(row.remoteName,pin,start,end);
      row = await transition(row,"SYNCING",{remoteId});
    } catch (error) {
      // An error envelope can still represent a lost downstream response.
      // Keep the durable intent, and reconcile by label before any further write.
      if(error instanceof TuyaNotSent) await transition(row,"QUEUED",{pinCipher:null,startAt:null,endAt:null},"Could not obtain a temporary key; queued for retry.");
      else await transition(row,"REVIEW",{},error instanceof TuyaRejected ? "Tuya rejected creation; verify its outcome before retrying." : "Creation response was uncertain; no duplicate will be attempted.");
      return;
    }
  }
  if (!row.remoteId || !row.pinCipher) { await transition(row,"REVIEW",{},"Managed credential metadata is incomplete."); return; }
  let remote = await client.get(row.remoteId);
  if ([3,4,5,6].includes(remote.delivery_status??0)) { await transition(row,"REVIEW",{},"Tuya reports failed or conflicting password delivery; review in the app."); return; }
  if (!remoteMatches(remote,row) || remote.phase === 0 || remote.phase === 3) {
    await transition(row,"REVIEW",{},"Tuya credential is missing, deleted, or being deleted."); return;
  }
  if (!remoteConfirmed(remote,start,end)) {
    const sameRequested = +row.startAt! === +start && +row.endAt! === +end;
    if (remote.phase === 1 && sameRequested) {
      await transition(row,"SYNCING",{},"Waiting for the lock to accept the passcode."); return;
    }
    if (remote.effective_time === Math.floor(+start/1000) && remote.invalid_time === Math.floor(+end/1000)) {
      await transition(row,"SYNCING",{},"Tuya has not verified delivery."); return;
    }
    // Never silently cut off someone whose access has already started.
    if (row.startAt && row.startAt <= now && row.endAt && end < row.endAt && end <= now) {
      await transition(row,"REVIEW",{},"Active guest access requires manual review."); return;
    }
    row = await transition(row,"SYNCING",{startAt:start,endAt:end});
    const updated = await client.modify(row.remoteId!,row.remoteName,openPin(row.pinCipher!,cfg.pinKey,row.bookingId),start,end);
    if (updated !== true) { await transition(row,"REVIEW",{},"Tuya did not accept the changed window."); return; }
    remote = await client.get(row.remoteId!);
  }
  if (remoteMatches(remote,row) && remoteConfirmed(remote,start,end)) {
    await transition(row,"CONFIRMED",{startAt:start,endAt:end,verifiedAt:new Date()});
  } else await transition(row,"SYNCING",{},"Waiting for the lock to confirm the exact validity window.");
}

export async function syncTuyaAccess() {
  // Re-read the enable switch under the same lease as credential changes;
  // a worker that began before Pause must never issue a code after Pause.
  if(!tuyaInstalled())return {ok:true,skipped:"Tuya not enabled or configured"};
  return withTuyaLease(async () => {
    const cfg = await getRuntimeTuyaConfig();
    if (!cfg || !process.env.CRON_SECRET) return { ok: true, skipped: "Tuya not enabled or configured" };
    const deadline = Date.now()+40_000;
    const client = new TuyaClient(cfg), plans = await loadTuyaPlans();
    const rows = await prisma.tuyaStayAccess.findMany({ where: { status: { notIn: STOPPED } } });
    // Revocations and changed existing code windows first; then new requests.
    rows.sort((a,b) => {
      const rank = (r: TuyaStayAccess) => r.status === "REVOKING" ? 0 : r.remoteId && r.status !== "CONFIRMED" ? 1 : !r.remoteId ? 2 : 3;
      return rank(a)-rank(b) || +a.updatedAt - +b.updatedAt;
    });
    // On a periodic run check current/future windows; confirmed records outside
    // 24h are cheap to skip only if their computed window still matches.
    let checked=0;
    for (const row of rows) {
      if (Date.now() >= deadline) break;
      const plan = plans.get(row.bookingId);
      if (row.status === "CONFIRMED" && plan?.ok && row.startAt && row.endAt && row.verifiedAt &&
          plan.window.start.getTime() === +row.startAt && plan.window.end.getTime() === +row.endAt &&
          (+row.startAt-Date.now()>24*HOUR || (Date.now()-+row.verifiedAt<6*HOUR && +row.verifiedAt>=+row.startAt-24*HOUR))) continue;
      try { await syncOne(row,plan,cfg,client,new Date(),plans); checked++; }
      catch {
        const current = await prisma.tuyaStayAccess.findUnique({ where: { bookingId: row.bookingId } });
        if (current && !STOPPED.includes(current.status)) await transition(current,current.status === "REVOKING" ? "REVOKING" : current.pinCipher && !current.remoteId ? "REVIEW" : "CHECK_REQUIRED",{},"Tuya could not verify the operation. Retry or review in the app.");
      }
    }
    return { ok:true, checked, remaining: rows.length-checked };
  });
}

/** Authenticated admin data only. Verified PINs remain separate from nominated
 * PINs so the latter never populate guest messages or mark prep complete. */
export async function readTuyaAccess(): Promise<{ data: TuyaAccessData; passcodes: Record<string,string> }> {
  const summary=await connectionSummary();
  const data: TuyaAccessData = { ...summary, buffers:DEFAULT_ACCESS_BUFFERS, stays:{} };
  const passcodes: Record<string,string> = {};
  if (!tuyaInstalled()) return {data,passcodes};
  const [rows, settings] = await Promise.all([prisma.tuyaStayAccess.findMany({where:{isStandalone:false}}), prisma.tuyaAccessSettings.findUnique({where:{id:"default"}})]);
  if (settings) data.buffers = { earlyMinutes:settings.earlyMinutes, lateMinutes:settings.lateMinutes, cleaningMinutes:settings.cleaningMinutes };
  const cfg = await getRuntimeTuyaConfig();
  for (const r of rows) {
    if(r.isStandalone)continue;
    data.stays[r.bookingId] = { status:r.status, startAt:r.startAt?.toISOString()??null,endAt:r.endAt?.toISOString()??null,verifiedAt:r.verifiedAt?.toISOString()??null,earlyMinutes:r.earlyMinutes,lateMinutes:r.lateMinutes,reason:r.lastError??((r.approvedWarnings??[]).length?"Admin-approved manual access exception recorded.":null), passwordName:r.remoteName, nominatedPasscode:null };
    const verified = r.status === "CONFIRMED" && !!r.verifiedAt;
    const editing = r.status === "EDIT_SYNCING" && !!r.remoteId;
    const nominated = r.status === "SYNCING" && !!r.remoteId || editing;
    const cipher=editing?r.pendingPinCipher:r.pinCipher;
    const end=editing?r.pendingEndAt:r.endAt;
    if(editing){data.stays[r.bookingId].status="SYNCING";data.stays[r.bookingId].passwordName=r.pendingName??r.remoteName;data.stays[r.bookingId].startAt=r.pendingStartAt?.toISOString()??null;data.stays[r.bookingId].endAt=end?.toISOString()??null;}
    if (cfg && r.deviceId===cfg.deviceId && cipher && end && end > new Date() && (verified || nominated)) {
      try {
        const code = openPin(cipher,cfg.pinKey,r.bookingId)+"#";
        if (verified) passcodes[r.bookingId] = code;
        else data.stays[r.bookingId].nominatedPasscode = code;
      }
      catch { data.stays[r.bookingId].status="REVIEW"; data.stays[r.bookingId].reason="Cannot decrypt this managed code."; }
    }
  }
  return {data,passcodes};
}

export async function verifyManagedCodeForCopy(bookingId:string): Promise<boolean> {
  return withTuyaLease(async()=>{
    const cfg=await getRuntimeTuyaConfig();
    if(!cfg) return false;
    const row=await prisma.tuyaStayAccess.findUnique({where:{bookingId}});
    if(!row||row.status!=="CONFIRMED"||!row.remoteId||row.deviceId!==cfg.deviceId||!row.startAt||!row.endAt||row.endAt<=new Date()) return false;
    try {
      const plan=(await loadTuyaPlans()).get(bookingId);
      if(!plan?.ok || +row.startAt < +plan.window.start || +row.endAt!==+plan.window.end) throw new Error("Access window changed");
      const client=new TuyaClient(cfg);
      if(await guestRemoteConflict(await client.list(),row.startAt!,row.endAt!,row.remoteId,plan.window.cleaningMinutes,row.deviceId,row)) throw new Error("Overlapping access");
      const remote=await client.get(row.remoteId);
      if(remoteMatches(remote,row)&&remoteConfirmed(remote,row.startAt,row.endAt)) {
        await prisma.tuyaStayAccess.update({where:{bookingId},data:{verifiedAt:new Date()}});
        return true;
      }
    } catch { /* never expose an unverifiable credential */ }
    await transition(row,"CHECK_REQUIRED",{},"The lock could not verify this passcode. Retry before sharing.");
    return false;
  });
}

export async function acknowledgeManualRevocation(bookingId:string) {
  const cfg=await getRuntimeTuyaConfig();
  if(!cfg)throw new ValidationError("Tuya is not configured.");
  await withTuyaLease(async()=>{
    const row=await prisma.tuyaStayAccess.findUniqueOrThrow({where:{bookingId}});
    if(row.status!=="REVOKING"||row.deviceId!==cfg.deviceId)throw new ValidationError("No pending revocation for this lock.");
    const client=new TuyaClient(cfg);
    const records=(await client.list()).filter(p=>p.name===row.remoteName || p.name===row.pendingName || (!!row.remoteId && idOf(p)===row.remoteId));
    if(records.some(p=>p.phase!==0))throw new ValidationError("Tuya still lists the credential as not deleted.");
    await transition(row,"REVOKED",{pinCipher:null,verifiedAt:new Date(),...clearPending},"Owner confirmed removal in the lock app; no live matching Tuya record.");
  });
}
