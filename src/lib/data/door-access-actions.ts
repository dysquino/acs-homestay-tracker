"use server";
import {createHash,randomUUID} from "node:crypto";
import type {TuyaStayAccess} from "@prisma/client";
import {homestayToday} from "@/lib/booking-link";
import {prisma} from "@/lib/prisma";
import {parseManilaLocal,type DoorCodeInput,type DoorCodeInventory} from "@/lib/door-access";
import {generatePin,openPin,TuyaClient,type RemotePassword,type TuyaConfig} from "@/lib/tuya-client";
import {ValidationError} from "@/lib/validation";
import {requireSiteAccess} from "./access";
import {getRuntimeTuyaConfig} from "./tuya-config";
import {createStandaloneCredential,guestPasswordName,guestRemoteConflict,idOf,loadTuyaPlans,remoteMatches,remoteConfirmed,remoteOverlaps,revokeLocked,stagePasscodeEdit,syncTuyaAccess,withTuyaLease} from "./tuya-lifecycle";
import {airbnbBlocks} from "./airbnb-calendar";
import {dateToISO} from "./mappers";

const STOPPED=["REVOKED","EXPIRED"];
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const dateOf=(n:number|undefined)=>typeof n==="number"&&Number.isFinite(n)&&n>0?new Date(n*1000):null;
const iso=(d:Date|null|undefined)=>d&&Number.isFinite(+d)?d.toISOString():null;
function remoteVersion(p:RemotePassword){return digest([idOf(p),p.name,p.effective_time,p.invalid_time]);}
function localVersion(r:TuyaStayAccess){return digest([r.bookingId,r.remoteId,r.remoteName,r.status,r.startAt,r.endAt,r.pendingName,r.updatedAt]);}
function dateStatus(status:string,start:Date|null,end:Date|null){if(status==="CONFIRMED"){if(end&&end<=new Date())return "EXPIRED";return start&&start>new Date()?"SCHEDULED":"IN_USE";}return status;}
function remoteStatus(p:RemotePassword){
  if(p.phase===0)return "REVOKED"; if(p.phase===3)return "REVOKING"; if([3,4,5,6].includes(p.delivery_status??0))return "REVIEW";
  if(dateOf(p.invalid_time)&&dateOf(p.invalid_time)!<=new Date())return "EXPIRED";
  if(p.phase===2&&(p.delivery_status===undefined||p.delivery_status===2))return dateStatus("CONFIRMED",dateOf(p.effective_time),dateOf(p.invalid_time));
  return p.phase===1?"SYNCING":"UNKNOWN";
}
function label(name:string){return name.replace(/-[0-9a-f]{16}$/," ").trim()||name;}
function reveal(row:TuyaStayAccess,cfg:TuyaConfig|null){
  if(!cfg||row.deviceId!==cfg.deviceId||!row.endAt||row.endAt<=new Date()||!row.remoteId)return null;
  if(row.status!=="CONFIRMED"&&row.status!=="SYNCING"&&row.status!=="EDIT_SYNCING")return null;
  const cipher=row.status==="EDIT_SYNCING"?row.pendingPinCipher:row.pinCipher;
  if(!cipher)return null;
  try{return openPin(cipher,cfg.pinKey,row.bookingId)+"#";}catch{return null;}
}
export async function listDoorCodes():Promise<DoorCodeInventory>{
  await requireSiteAccess();
  const [cfg,writable,property,rows,bookings]=await Promise.all([getRuntimeTuyaConfig(true),getRuntimeTuyaConfig(),prisma.homestaySettings.findUnique({where:{id:"default"},select:{checkInTime:true,checkOutTime:true}}),prisma.tuyaStayAccess.findMany(),prisma.booking.findMany({select:{id:true,guestName:true}})]);
  const inventory:DoorCodeInventory={connected:!!cfg,writable:!!writable&&!!process.env.CRON_SECRET,remoteAvailable:false,entries:[],checkInTime:property?.checkInTime??"2:00 PM",checkOutTime:property?.checkOutTime??"11:00 AM"};
  let remote:RemotePassword[]=[];if(cfg)try{remote=await new TuyaClient(cfg).list();inventory.remoteAvailable=true;}catch{/* keep local status and do not permit stale external mutations */}
  const matched=new Set<string>();const names=new Map(bookings.map(b=>[b.id,b.guestName]));
  for(const r of rows){
    if(r.deviceId!==cfg?.deviceId)continue;
    const found=remote.find(p=>r.remoteId?idOf(p)===r.remoteId:p.name===r.remoteName);if(found)matched.add(idOf(found));
    const status=dateStatus(r.status,r.startAt,r.endAt);
    const live=!STOPPED.includes(status)&&status!=="REVOKING";
    const exact=!!found&&(remoteMatches(found,r)|| (!!r.pendingName&&found.name===r.pendingName&&idOf(found)===r.remoteId));
    const verifiedLive=exact&&[1,2].includes(found!.phase??-1)&&![3,4,5,6].includes(found!.delivery_status??0);
    const displayedStart=r.status==="EDIT_SYNCING"?r.pendingStartAt:r.startAt,displayedEnd=r.status==="EDIT_SYNCING"?r.pendingEndAt:r.endAt;
    const matchingWindow=!!found&&!!displayedStart&&!!displayedEnd&&found.effective_time===Math.floor(+displayedStart/1000)&&found.invalid_time===Math.floor(+displayedEnd/1000);
    const confirmed=verifiedLive&&matchingWindow&&!!r.startAt&&!!r.endAt&&remoteConfirmed(found!,r.startAt,r.endAt);
    const displayStatus=inventory.remoteAvailable&&r.remoteId&&live?(!exact?"REVIEW":found!.phase===0?"REVOKED":found!.phase===3?"REVOKING":!verifiedLive?"REVIEW":r.status==="CONFIRMED"&&!confirmed?"CHECK_REQUIRED":status):status;
    inventory.entries.push({key:r.bookingId,version:localVersion(r),name:r.isStandalone||!r.remoteName.startsWith("acs-")?label(r.pendingName??r.remoteName):names.get(r.bookingId)??label(r.remoteName),passwordName:r.pendingName??r.remoteName,source:r.isStandalone?"standalone":"booking",bookingId:r.isStandalone?null:r.bookingId,bookingName:r.isStandalone?null:names.get(r.bookingId)??null,pin:inventory.remoteAvailable&&verifiedLive&&matchingWindow&&(r.status!=="CONFIRMED"||confirmed)?reveal(r,writable):null,startAt:iso(r.pendingStartAt??r.startAt),endAt:iso(r.pendingEndAt??r.endAt),status:displayStatus,reason:r.lastError??((r.approvedWarnings??[]).length?"Admin-approved manual access exception recorded.":null),canReissue:inventory.writable&&!r.isStandalone&&r.status==="REVOKED"&&names.has(r.bookingId),canEdit:inventory.writable&&inventory.remoteAvailable&&live&&verifiedLive&&matchingWindow&&!r.pendingName&&!!r.remoteId,canDelete:inventory.writable&&live,canAdjustWindow:inventory.writable&&live&&!r.isStandalone&&!r.pendingName,earlyMinutes:r.earlyMinutes,lateMinutes:r.lateMinutes});
  }
  for(const p of remote){const id=idOf(p);if(!id||matched.has(id))continue;const status=remoteStatus(p),start=dateOf(p.effective_time),end=dateOf(p.invalid_time);const live=!STOPPED.includes(status)&&status!=="REVOKING"&&typeof p.name==="string"&&!!start&&!!end;
    inventory.entries.push({key:`remote:${id}`,version:remoteVersion(p),name:p.name??"Unnamed Tuya code",passwordName:p.name??"",source:"tuya",bookingId:null,bookingName:null,pin:null,startAt:iso(start),endAt:iso(end),status,reason:null,canReissue:false,canEdit:inventory.writable&&live&&[1,2].includes(p.phase??-1)&&![3,4,5,6].includes(p.delivery_status??0),canDelete:inventory.writable&&live,canAdjustWindow:false,earlyMinutes:null,lateMinutes:null});
  }
  inventory.entries.sort((a,b)=>Number(STOPPED.includes(a.status))-Number(STOPPED.includes(b.status))||(a.startAt??"9999").localeCompare(b.startAt??"9999"));
  return inventory;
}
async function configured(){const cfg=await getRuntimeTuyaConfig();if(!cfg||!process.env.CRON_SECRET)throw new ValidationError("Enable Tuya access and scheduled verification in Settings first.");return cfg;}
function validateName(value:string){if(typeof value!=="string"||!value.trim()||Array.from(value.trim()).length>40||/[\p{Cc}\p{Cf}]/u.test(value))throw new ValidationError("Enter a name of up to 40 characters.");return value.trim();}
function validatePin(value:string){if(typeof value!=="string"||!/^\d{7}#?$/.test(value.trim()))throw new ValidationError("Enter seven digits or leave blank for a generated code.");return value.trim().replace(/#$/,"");}
function checkWindow(start:Date,end:Date,allowExistingStart=false){const now=Date.now();if(+end<=now||+end<=+start||+end-+start>31*86400_000||(!allowExistingStart&&+start<now-60_000))throw new ValidationError("Choose a future access window of up to 31 days.");}
function confirm(input:boolean){if(input!==true)throw new ValidationError("Confirm this change to physical door access.");}
/** Standalone access must not intrude into any guest access window, including
 * calendar-only stays. The same-day spare turnover interval is still usable. */
async function assertVacant(start:Date,end:Date){
  const [plans,calendar,bookings,blocks]=await Promise.all([loadTuyaPlans(),airbnbBlocks(),prisma.booking.findMany({select:{id:true,checkIn:true,checkOut:true}}),prisma.dateBlock.findMany({select:{id:true,startDate:true,endDate:true}})]);
  if(!calendar.status.enabled||!calendar.status.fetchedAt||calendar.status.error)throw new ValidationError("The Airbnb calendar is unavailable; verify vacancy before creating standalone access.");
  if([...plans.values()].some(p=>p.ok&&p.window.start<end&&p.window.end>start))throw new ValidationError("The requested time overlaps a guest or blocked access window.");
  const nearby=(a:string,b:string)=>new Date(`${a}T00:00:00+08:00`).getTime()-86400_000<+end&&new Date(`${b}T00:00:00+08:00`).getTime()+2*86400_000>+start;
  const ranges=[...bookings.map(b=>({id:b.id,a:dateToISO(b.checkIn),b:dateToISO(b.checkOut)})),...blocks.map(b=>({id:`blocked:${b.id}`,a:dateToISO(b.startDate),b:dateToISO(b.endDate)})),...[...calendar.blocks,...calendar.finished.filter(b=>b.checkOut>=homestayToday())].map((b,i)=>({id:`ical:${b.code??`${b.checkIn}:${b.checkOut}:${i}`}`,a:b.checkIn,b:b.checkOut}))];
  if(ranges.some(r=>nearby(r.a,r.b)&&!plans.get(r.id)?.ok))throw new ValidationError("A nearby reservation or date block needs review before this access window can be used.");
}
async function assertPinAvailable(cfg:TuyaConfig,pin:string,except?:string){
  const rows=await prisma.tuyaStayAccess.findMany({where:{deviceId:cfg.deviceId,status:{notIn:STOPPED}}});
  for(const r of rows){if(r.bookingId===except)continue;for(const cipher of [r.pinCipher,r.pendingPinCipher])if(cipher&&openPin(cipher,cfg.pinKey,r.bookingId)===pin)throw new ValidationError("That code is already assigned to another managed credential. Choose another one.");}
}
async function selectedRow(key:string,version:string,cfg:TuyaConfig,client:TuyaClient){
  if(typeof key!=="string"||typeof version!=="string")throw new ValidationError("Select a password again.");
  if(key.startsWith("remote:")){
    const id=key.slice(7);if(!/^\d+$/.test(id))throw new ValidationError("Invalid Tuya record.");
    const p=await client.get(id);if(idOf(p)!==id||remoteVersion(p)!==version||!p.name||!dateOf(p.effective_time)||!dateOf(p.invalid_time))throw new ValidationError("The remote password changed. Refresh and select it again.");
    const existing=await prisma.tuyaStayAccess.findFirst({where:{deviceId:cfg.deviceId,OR:[{remoteId:id},{remoteName:p.name},{pendingName:p.name}]}});if(existing)throw new ValidationError("This password is linked to a tracker record. Refresh the list.");
    return {row:null,p,id};
  }
  const row=await prisma.tuyaStayAccess.findUnique({where:{bookingId:key}});if(!row||row.deviceId!==cfg.deviceId||localVersion(row)!==version)throw new ValidationError("The password changed. Refresh and select it again.");
  return {row,p:row.remoteId?await client.get(row.remoteId):null,id:row.remoteId};
}
async function adoptExternal(cfg:TuyaConfig,p:RemotePassword,id:string){
  // Store an exact remote identity before an external write; its original PIN
  // is not recoverable from Tuya and must never be fabricated.
  const bookingId=`standalone:${randomUUID()}`;
  return prisma.tuyaStayAccess.create({data:{bookingId,isStandalone:true,deviceId:cfg.deviceId,remoteName:p.name!,remoteId:id,startAt:dateOf(p.effective_time),endAt:dateOf(p.invalid_time),status:"SYNCING"}});
}
async function createCode(input:DoorCodeInput){
  await requireSiteAccess();confirm(input.confirmed);const name=validateName(input.name);
  return withTuyaLease(async()=>{
    const cfg=await configured(),client=new TuyaClient(cfg);let start=parseManilaLocal(input.start);const end=parseManilaLocal(input.end);checkWindow(start,end);if(start<=new Date())start=new Date(Math.ceil(Date.now()/1000)*1000+30_000);checkWindow(start,end);
    await assertVacant(start,end);
    const list=await client.list();if(list.filter(p=>p.phase!==0&&(p.invalid_time??Infinity)>Date.now()/1000).length>=10)throw new ValidationError("The lock has reached its temporary password capacity.");
    if(list.some(p=>remoteOverlaps(p,start,end)))throw new ValidationError("Another lock passcode overlaps this access window.");
    const pin=input.pin.trim()?validatePin(input.pin):generatePin();await assertPinAvailable(cfg,pin);
    await createStandaloneCredential(cfg,client,name,pin,start,end);
  });
}
async function editCode(key:string,version:string,input:DoorCodeInput){
  await requireSiteAccess();confirm(input.confirmed);const name=validateName(input.name);
  return withTuyaLease(async()=>{
    const cfg=await configured(),client=new TuyaClient(cfg);const selected=await selectedRow(key,version,cfg,client);let {row}=selected;const {p,id}=selected;
    if(!p||!id||![1,2].includes(p.phase??-1)||[3,4,5,6].includes(p.delivery_status??0)||row?.pendingName||row&&(!remoteMatches(p,row)||STOPPED.includes(row.status)||row.status==="REVOKING"))throw new ValidationError("The current code cannot be edited safely. Refresh its status first.");
    const start=row&&!row.isStandalone?row.startAt:parseManilaLocal(input.start);const end=row&&!row.isStandalone?row.endAt:parseManilaLocal(input.end);
    if(!start||!end)throw new ValidationError("Missing access window.");checkWindow(start,end,!!row&&row.startAt?.getTime()===start.getTime()||dateOf(p.effective_time)?.getTime()===start.getTime());
    if(!row||row.isStandalone)await assertVacant(start,end);else {const plan=(await loadTuyaPlans()).get(row.bookingId);if(!plan?.ok||start<plan.window.start||+end!==+plan.window.end)throw new ValidationError("Booking access window needs review first.");}
    const remotes=await client.list();
    if(row&&!row.isStandalone){const plan=(await loadTuyaPlans()).get(row.bookingId);if(!plan?.ok||await guestRemoteConflict(remotes,start,end,id,plan.window.cleaningMinutes,cfg.deviceId,row))throw new ValidationError("Another lock credential overlaps or leaves too little turnover time.");}
    else if(remotes.some(other=>remoteOverlaps(other,start,end,id)))throw new ValidationError("Another lock credential overlaps the requested access window.");
    const pin=input.pin.trim()?validatePin(input.pin):row?.pinCipher?openPin(row.pinCipher,cfg.pinKey,row.bookingId):null;if(!pin)throw new ValidationError("Enter a replacement PIN; Tuya does not return the original.");await assertPinAvailable(cfg,pin,row?.bookingId);
    if(!row)row=await adoptExternal(cfg,p,id);
    await stagePasscodeEdit(row,client,cfg,name,pin,start,end);
  });
}
async function deleteCode(key:string,version:string,confirmed:boolean){
  await requireSiteAccess();confirm(confirmed);
  return withTuyaLease(async()=>{
    const cfg=await configured(),client=new TuyaClient(cfg);const selected=await selectedRow(key,version,cfg,client);let row=selected.row;
    if(!row){if(!selected.p||!selected.id)throw new ValidationError("Tuya record unavailable.");row=await adoptExternal(cfg,selected.p,selected.id);}
    // Booking remains intact. A linked credential is not automatically recreated.
    try{if(await revokeLocked(row,client))return {verified:true};}catch{/* retain durable revocation state; never claim deletion */}
    await prisma.tuyaStayAccess.update({where:{bookingId:row.bookingId},data:{status:"REVOKING",lastError:"Revocation has not been verified. Refresh and review in Tuya."}});
    return {verified:false};
  });
}
async function reissueCode(key:string,version:string,confirmed:boolean){
  await requireSiteAccess();confirm(confirmed);
  await withTuyaLease(async()=>{
    const cfg=await configured(),client=new TuyaClient(cfg);const selected=await selectedRow(key,version,cfg,client);const row=selected.row;
    if(!row||row.isStandalone||row.status!=="REVOKED"||selected.p&&selected.p.phase!==0)throw new ValidationError("Only a verified revoked booking credential can be reissued.");
    const booking=await prisma.booking.findUnique({where:{id:key},select:{guestName:true,checkOut:true}});
    if(!booking||dateToISO(booking.checkOut)<homestayToday())throw new ValidationError("The booking has ended.");
    const saved=await prisma.stayPreparation.findUnique({where:{bookingId:key},select:{doorPasscode:true}});if(saved?.doorPasscode.trim())throw new ValidationError("A manually saved code exists. Review it first.");
    await prisma.tuyaStayAccess.update({where:{bookingId:key},data:{remoteName:guestPasswordName(booking.guestName,`${key}:${randomUUID()}`),remoteId:null,pinCipher:null,pendingName:null,pendingPinCipher:null,pendingStartAt:null,pendingEndAt:null,approvedWarnings:[],startAt:null,endAt:null,verifiedAt:null,lastError:null,status:"QUEUED"}});
    await prisma.tuyaAccessEvent.create({data:{bookingId:key,action:"REISSUE_REQUESTED"}});
  });
  await syncTuyaAccess();
}
// Return only vetted validation messages to the UI. Vendor payloads and
// unexpected exceptions may contain sensitive information and stay private.
async function result(work:()=>Promise<unknown>){
  try{const value=await work();return {ok:true,message:value&&typeof value==="object"&&"verified" in value&&value.verified===false?"Revocation requested; still awaiting lock confirmation.":"Request recorded. Check the lock status before sharing."};}
  catch(error){return {ok:false,message:error instanceof ValidationError?error.message:"The operation could not be verified. Refresh the list before trying again."};}
}
export async function createDoorCode(input:DoorCodeInput){return result(()=>createCode(input));}
export async function editDoorCode(key:string,version:string,input:DoorCodeInput){return result(()=>editCode(key,version,input));}
export async function deleteDoorCode(key:string,version:string,confirmed:boolean){return result(()=>deleteCode(key,version,confirmed));}
export async function reissueDoorCode(key:string,version:string,confirmed:boolean){return result(()=>reissueCode(key,version,confirmed));}
export async function syncDoorCodes(){return result(async()=>{await requireSiteAccess();await configured();return syncTuyaAccess();});}
