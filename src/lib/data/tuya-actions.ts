"use server";
import {createHash} from "node:crypto";
import { prisma } from "@/lib/prisma";
import { TuyaClient } from "@/lib/tuya-client";
import { accessOverrideMinutes, formatAccessTime, validateBuffer, type AccessBuffers, type OverrideResult, type OverrideWarning } from "@/lib/tuya-access-window";
import { ValidationError } from "@/lib/validation";
import { requireSiteAccess } from "./access";
import { acknowledgeManualRevocation, enqueueTuyaAccess, guestRemoteWarnings, invalidateTuyaWindows, loadTuyaPlans, readTuyaAccess, requestTuyaSync, syncTuyaAccess, requireActiveAccessConfirmation, verifyManagedCodeForCopy, withTuyaLease } from "./tuya-lifecycle";

import { connectionSummary, decryptConnection, derivedKey, encryptConnection, getRuntimeTuyaConfig, productionConfigAllowed, readConnection, selectKeySource, validateTuyaCredentials, type TuyaCredentialInput } from "./tuya-config";

async function requireConfigured() {
  if (!await getRuntimeTuyaConfig()) throw new ValidationError("Tuya is not configured.");
}

/** Manual adoption of an existing future booking is explicit and admin-gated. */
export async function prepareTuyaPasscode(bookingId: string) {
  await requireSiteAccess(); await requireConfigured();
  await withTuyaLease(async () => {
    await prisma.$transaction(async tx => {
      const booking = await tx.booking.findUniqueOrThrow({where:{id:bookingId},select:{id:true,checkOut:true,guestName:true}});
      const saved = await tx.stayPreparation.findUnique({where:{bookingId},select:{doorPasscode:true}});
      if (saved?.doorPasscode.trim()) throw new ValidationError("This stay has a manually confirmed passcode. Keep it or review it in Tuya; it will not be replaced.");
      await enqueueTuyaAccess(tx,booking,true);
      await invalidateTuyaWindows(tx);
    });
  });
  await syncTuyaAccess();
  return (await readTuyaAccess()).data.stays[bookingId] ?? null;
}

/** First evaluate without changing bookings or lock records. If an exact
 * conflict exists, return it for a second, deliberate administrator approval.
 * The token is bound to the fresh proposal: a changed window needs new consent. */
export async function setTuyaAccessOverride(bookingId:string, earlyTime:string|null, lateTime:string|null, confirmed:boolean, warningToken?:string):Promise<OverrideResult> {
  await requireSiteAccess(); await requireConfigured();
  requireActiveAccessConfirmation(confirmed);
  try {
    const outcome=await withTuyaLease(async()=>{
      const cfg=await getRuntimeTuyaConfig();if(!cfg)throw new ValidationError("Tuya is paused or not configured.");
      const property=await prisma.homestaySettings.findUnique({where:{id:"default"},select:{checkInTime:true,checkOutTime:true}});
      const earlyMinutes=accessOverrideMinutes(earlyTime,property?.checkInTime??"2:00 PM","early");
      const lateMinutes=accessOverrideMinutes(lateTime,property?.checkOutTime??"11:00 AM","late");
      const row=await prisma.tuyaStayAccess.findUniqueOrThrow({where:{bookingId}});
      if(row.isStandalone||row.pendingName||["REVOKED","REVOKING","EXPIRED"].includes(row.status)||row.deviceId!==cfg.deviceId)throw new ValidationError("Access is no longer editable.");
      const same=row.earlyMinutes===earlyMinutes&&row.lateMinutes===lateMinutes;
      const proposed={bookingId,earlyMinutes,lateMinutes,approvedWarnings:same?row.approvedWarnings:[]};
      const plans=await loadTuyaPlans(proposed);const plan=plans.get(bookingId);
      if(!plan?.window)throw new ValidationError(plan&&!plan.ok?plan.reason:"Cannot verify the proposed access window.");
      const window=plan.window;
      // Last-minute credentials cannot start before now; preview the actual
      // start used by reconciliation for an already issued active credential.
      const start=window.start<new Date()&&row.startAt&&row.startAt<new Date()?row.startAt:window.start;
      const planWarnings=plan.warnings??[];
      const ids=[...new Set(planWarnings.flatMap(w=>w.bookingIds).filter(id=>!id.startsWith("ical:")&&!id.startsWith("blocked:")))];
      const names=new Map((await prisma.booking.findMany({where:{id:{in:ids}},select:{id:true,guestName:true}})).map(b=>[b.id,b.guestName]));
      const name=(id:string)=>names.get(id)??(id.startsWith("ical:")?"Unimported Airbnb stay":id.startsWith("blocked:")?"Blocked dates":"Another stay");
      const allWarnings=new Map<string,OverrideWarning&{approved:boolean}>();
      for(const w of planWarnings){
        const first=name(w.bookingIds[0]),second=name(w.bookingIds[1]);
        const times=`${first} expires ${formatAccessTime(w.firstEnd)}; ${second} starts ${formatAccessTime(w.secondStart)}.`;
        const message=w.kind==="unverified"?`${times} One of these stays has no verified tracker code. Confirm the actual access window in Tuya.`:w.kind==="overlap"?`${times} The codes overlap by ${w.minutes} minutes. Both guests could access the unit.`:`${times} Only ${w.minutes} minutes remain for cleaning (usual gap: ${window.cleaningMinutes} minutes).`;
        allWarnings.set(w.key,{key:w.key,message,approved:w.approved});
      }
      const client=new TuyaClient(cfg);
      const remoteWarnings=await guestRemoteWarnings(await client.list(),start,window.end,row.remoteId,window.cleaningMinutes,cfg.deviceId,proposed,planWarnings.map(w=>w.key));
      for(const w of remoteWarnings){const prior=allWarnings.get(w.key);if(!prior)allWarnings.set(w.key,w);else if(!w.approved&&!prior.approved)allWarnings.set(w.key,prior);}
      const warnings=[...allWarnings.values()].filter(w=>!w.approved).map(({key,message})=>({key,message}));
      // Only manual changes can be explicitly approved. Automatic defaults
      // must never acquire a blanket overlap exception.
      if(warnings.length&&earlyMinutes==null&&lateMinutes==null)throw new ValidationError("Automatic timing conflicts with another access window. Set a custom time to review the specific overlap.");
      const token=createHash("sha256").update(JSON.stringify([bookingId,earlyMinutes,lateMinutes,row.earlyMinutes,row.lateMinutes,start.toISOString(),window.end.toISOString(),warnings.map(w=>w.key).sort()])).digest("hex");
      if(warnings.length&&warningToken!==token)return {result:{status:"warning",warnings,token} as OverrideResult,changed:false};
      if(same&&!warnings.length)return {result:{status:"saved"} as OverrideResult,changed:false};
      const approved=[...new Set([...proposed.approvedWarnings,...warnings.map(w=>w.key)])];
      const acceptedPlan=(await loadTuyaPlans({...proposed,approvedWarnings:approved})).get(bookingId);
      if(!acceptedPlan?.ok)throw new ValidationError(acceptedPlan&&!acceptedPlan.ok?acceptedPlan.reason:"Cannot verify the approved window.");
      // No booking or lock mutations happened before this point.
      await invalidateTuyaWindows(prisma);
      await prisma.tuyaStayAccess.update({where:{bookingId},data:{earlyMinutes,lateMinutes,approvedWarnings:approved}});
      await prisma.tuyaAccessEvent.create({data:{bookingId,action:warnings.length?"OVERRIDE_WARNING_APPROVED":"OVERRIDE_SAVED",detail:warnings.length?`${warnings.length} exact access conflict(s) acknowledged`:undefined}});
      return {result:{status:"saved"} as OverrideResult,changed:true};
    });
    if(outcome.changed)requestTuyaSync();return outcome.result;
  }catch(error){return {status:"blocked",message:error instanceof ValidationError?error.message:"The access window could not be verified. Check the calendar and lock connection, then try again."};}
}

export async function setTuyaAccessDefaults(input:AccessBuffers,confirmed:boolean) {
  await requireSiteAccess(); await requireConfigured();
  requireActiveAccessConfirmation(confirmed);
  const values={ earlyMinutes:validateBuffer(input.earlyMinutes),lateMinutes:validateBuffer(input.lateMinutes),cleaningMinutes:validateBuffer(input.cleaningMinutes,240) };
  // Keep a positive cleaning interval.
  if(values.cleaningMinutes<30) throw new ValidationError("Allow at least 30 minutes for turnover.");
  await withTuyaLease(async()=>{
    const previous=await prisma.tuyaAccessSettings.findUnique({where:{id:"default"}});
    await invalidateTuyaWindows(prisma);
    await prisma.tuyaAccessSettings.upsert({where:{id:"default"},create:{id:"default",...values},update:values});
    try {
      const plans=await loadTuyaPlans();
      const rows=await prisma.tuyaStayAccess.findMany({where:{isStandalone:false,status:{notIn:["REVOKED","EXPIRED","REVOKING"]}},select:{bookingId:true}});
      if(rows.some(r=>!plans.get(r.bookingId)?.ok)) throw new ValidationError("These settings would create a conflicting access window. Reduce a buffer or review the affected stay.");
    } catch(e) {
      if(previous)await prisma.tuyaAccessSettings.update({where:{id:"default"},data:{earlyMinutes:previous.earlyMinutes,lateMinutes:previous.lateMinutes,cleaningMinutes:previous.cleaningMinutes}});
      else await prisma.tuyaAccessSettings.delete({where:{id:"default"}});
      throw e;
    }
    await invalidateTuyaWindows(prisma);
  });
  requestTuyaSync();
}

export async function refreshTuyaAccess() {
  await requireSiteAccess(); await requireConfigured();
  return syncTuyaAccess();
}

export async function verifyTuyaCodeForMessage(bookingId:string) {
  await requireSiteAccess();
  return verifyManagedCodeForCopy(bookingId);
}

/** Save encrypted credentials only in production. The write switch defaults
 * OFF and cannot be enabled by submitting this form. No request to Tuya here. */
export async function saveTuyaConnection(input:TuyaCredentialInput){
  await requireSiteAccess();
  if(!productionConfigAllowed())throw new ValidationError("Secure configuration is available only on production.");
  const credentials=validateTuyaCredentials(input);
  await withTuyaLease(async()=>{
    const previous=await readConnection();
    if(previous?.enabled)throw new ValidationError("Pause automated lock access before changing credentials.");
    const active=await prisma.tuyaStayAccess.count({where:{status:{notIn:["REVOKED","EXPIRED"]}}});
    // A different lock or storage key cannot be adopted while a managed code
    // may exist. Otherwise deletion and decryption could silently target the wrong lock.
    if(active){
      if(!previous)throw new ValidationError("Resolve existing environment-managed codes before migrating credentials.");
      const old=decryptConnection(previous.credentialCipher,previous.keySource);
      if(old.deviceId!==credentials.deviceId)throw new ValidationError("Resolve managed codes on the existing lock before changing the device.");
    }
    const keySource=previous?.keySource as ReturnType<typeof selectKeySource> ?? selectKeySource();
    if(!keySource||!derivedKey(keySource,"connection"))throw new ValidationError("No strong deployment secret is available for secure storage.");
    const credentialCipher=encryptConnection(credentials,keySource);
    await prisma.tuyaLockConnection.upsert({where:{id:"default"},create:{id:"default",credentialCipher,keySource,enabled:false},update:{credentialCipher,keySource,enabled:false,testedAt:null}});
  });
  return connectionSummary();
}

/** Read-only probe is intentionally available with the write switch off. No
 * credentials or guest password data are returned to the client. */
export async function testTuyaConnection() {
  await requireSiteAccess();
  return withTuyaLease(async()=>{
    const config=await getRuntimeTuyaConfig(true);
    if(!config)throw new ValidationError("Tuya credentials are incomplete.");
    const passwords=await new TuyaClient(config).list();
    const row=await readConnection();
    if(row)await prisma.tuyaLockConnection.update({where:{id:"default"},data:{testedAt:new Date()}});
    return {ok:true,count:passwords.length,connection:await connectionSummary()};
  });
}

/** Enabling acoustic/physical access is a distinct explicit owner action.
 * Saved credentials and a list-only test alone never enable writes. */
export async function setTuyaConnectionEnabled(enabled:boolean,confirmed:boolean) {
  await requireSiteAccess();
  if(!productionConfigAllowed()||confirmed!==true||typeof enabled!=="boolean")throw new ValidationError("Explicit confirmation is required.");
  await withTuyaLease(async()=>{
    const row=await readConnection();
    if(!row)throw new ValidationError("Save credentials first.");
    if(enabled){
      if(process.env.TUYA_LOCK_ENABLED==="false")throw new ValidationError("Deployment emergency lock pause is on.");
      if(!process.env.CRON_SECRET)throw new ValidationError("Scheduled lock reconciliation is not configured.");
      if(!row.testedAt||Date.now()-+row.testedAt>24*60*60_000||!await getRuntimeTuyaConfig(true))throw new ValidationError("Run a successful connection test first.");
    }
    await prisma.tuyaLockConnection.update({where:{id:"default"},data:{enabled}});
  });
  // No existing booking backfill. Only previously managed rows may be reconciled.
  if(enabled)requestTuyaSync();
  return connectionSummary();
}

export async function confirmTuyaManualRevocation(bookingId:string,confirmed:boolean) {
  await requireSiteAccess();
  if(confirmed!==true)throw new ValidationError("Confirm removal in the lock app first.");
  await acknowledgeManualRevocation(bookingId);
}
