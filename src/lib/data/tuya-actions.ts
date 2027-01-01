"use server";
import { prisma } from "@/lib/prisma";
import { getTuyaConfig, TuyaClient } from "@/lib/tuya-client";
import { validateBuffer, type AccessBuffers } from "@/lib/tuya-access-window";
import { ValidationError } from "@/lib/validation";
import { requireSiteAccess } from "./access";
import { acknowledgeManualRevocation, enqueueTuyaAccess, invalidateTuyaWindows, loadTuyaPlans, readTuyaAccess, requestTuyaSync, syncTuyaAccess, verifyLockAdmin, verifyManagedCodeForCopy, withTuyaLease } from "./tuya-lifecycle";

function requireConfigured() {
  if (!getTuyaConfig()) throw new ValidationError("Tuya is not configured.");
}

/** Manual adoption of an existing future booking is explicit and admin-gated. */
export async function prepareTuyaPasscode(bookingId: string, adminKey: string) {
  await requireSiteAccess(); requireConfigured(); verifyLockAdmin(adminKey);
  await withTuyaLease(async () => {
    await prisma.$transaction(async tx => {
      const booking = await tx.booking.findUniqueOrThrow({where:{id:bookingId},select:{id:true,checkOut:true}});
      const saved = await tx.stayPreparation.findUnique({where:{bookingId},select:{doorPasscode:true}});
      if (saved?.doorPasscode.trim()) throw new ValidationError("This stay has a manually confirmed passcode. Keep it or review it in Tuya; it will not be replaced.");
      await enqueueTuyaAccess(tx,booking,true);
      await invalidateTuyaWindows(tx);
    });
  });
  await syncTuyaAccess();
  return (await readTuyaAccess()).data.stays[bookingId] ?? null;
}

/** Overrides are evaluated against every reservation and date block, on the
 * server. Revert a rejected override instead of putting existing codes at risk. */
export async function setTuyaAccessOverride(bookingId:string, earlyMinutes:number|null, lateMinutes:number|null, adminKey:string) {
  await requireSiteAccess(); requireConfigured(); verifyLockAdmin(adminKey);
  if (earlyMinutes!==null) validateBuffer(earlyMinutes);
  if (lateMinutes!==null) validateBuffer(lateMinutes);
  await withTuyaLease(async()=>{
    const row=await prisma.tuyaStayAccess.findUniqueOrThrow({where:{bookingId}});
    if (["REVOKED","REVOKING","EXPIRED"].includes(row.status)) throw new ValidationError("Access is no longer editable.");
    await invalidateTuyaWindows(prisma);
    await prisma.tuyaStayAccess.update({where:{bookingId},data:{earlyMinutes,lateMinutes}});
    try {
      const plans=await loadTuyaPlans();
      const plan=plans.get(bookingId);
      if (!plan?.ok) throw new ValidationError(plan?.ok === false ? plan.reason : "Cannot verify access window.");
      // Do not let an override make a neighbor unsafe.
      const booking=await prisma.booking.findUniqueOrThrow({where:{id:bookingId},select:{checkIn:true,checkOut:true}});
      const neighbors=await prisma.booking.findMany({where:{id:{not:bookingId},OR:[{checkOut:booking.checkIn},{checkIn:booking.checkOut}]},select:{id:true}});
      if (neighbors.some(n=>!plans.get(n.id)?.ok)) throw new ValidationError("An adjacent booking needs review first.");
    } catch(e){
      await prisma.tuyaStayAccess.update({where:{bookingId},data:{earlyMinutes:row.earlyMinutes,lateMinutes:row.lateMinutes}});
      throw e;
    }
    await invalidateTuyaWindows(prisma);
    await prisma.tuyaAccessEvent.create({data:{bookingId,action:"OVERRIDE_SAVED"}});
  });
  requestTuyaSync();
}

export async function setTuyaAccessDefaults(input:AccessBuffers,adminKey:string) {
  await requireSiteAccess(); requireConfigured(); verifyLockAdmin(adminKey);
  const values={ earlyMinutes:validateBuffer(input.earlyMinutes),lateMinutes:validateBuffer(input.lateMinutes),cleaningMinutes:validateBuffer(input.cleaningMinutes,240) };
  // Keep a positive cleaning interval.
  if(values.cleaningMinutes<30) throw new ValidationError("Allow at least 30 minutes for turnover.");
  await withTuyaLease(async()=>{
    const previous=await prisma.tuyaAccessSettings.findUnique({where:{id:"default"}});
    await invalidateTuyaWindows(prisma);
    await prisma.tuyaAccessSettings.upsert({where:{id:"default"},create:{id:"default",...values},update:values});
    try {
      const plans=await loadTuyaPlans();
      const rows=await prisma.tuyaStayAccess.findMany({where:{status:{notIn:["REVOKED","EXPIRED","REVOKING"]}},select:{bookingId:true}});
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

export async function refreshTuyaAccess(adminKey:string) {
  await requireSiteAccess(); requireConfigured(); verifyLockAdmin(adminKey);
  return syncTuyaAccess();
}

export async function verifyTuyaCodeForMessage(bookingId:string) {
  await requireSiteAccess();
  return verifyManagedCodeForCopy(bookingId);
}

/** Read-only probe is intentionally available with the write switch off. */
export async function testTuyaConnection(adminKey:string) {
  await requireSiteAccess(); verifyLockAdmin(adminKey);
  const config=getTuyaConfig(true);
  if(!config)throw new ValidationError("Tuya credentials are incomplete.");
  const passwords=await new TuyaClient(config).list();
  return {ok:true,count:passwords.length};
}
export async function confirmTuyaManualRevocation(bookingId:string,adminKey:string,confirmed:boolean) {
  await requireSiteAccess();
  if(confirmed!==true)throw new ValidationError("Confirm removal in the lock app first.");
  await acknowledgeManualRevocation(bookingId,adminKey);
}
