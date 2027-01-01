"use client";
import {useCallback,useEffect,useState} from "react";
import {Button,LinkButton} from "@/components/ui/button";
import {Card} from "@/components/ui/card";
import {Input,Select} from "@/components/ui/field";
import {Modal} from "@/components/ui/modal";
import {KeyIcon,PlusIcon,EditIcon,TrashIcon,EyeIcon,CopyIcon,CheckIcon} from "@/components/ui/icons";
import {createDoorCode,deleteDoorCode,editDoorCode,listDoorCodes,reissueDoorCode,syncDoorCodes} from "@/lib/data/door-access-actions";
import {AccessWarningPanel} from "@/components/tuya/access-warning-panel";
import {AccessTimeFields} from "@/components/tuya/access-time-fields";
import {setTuyaAccessOverride} from "@/lib/data/tuya-actions";
import {doorCodeLabel,manilaLocalInput,type DoorCodeEntry,type DoorCodeInventory} from "@/lib/door-access";
import {accessTimeDraft,timeDraftOverride,formatAccessTime,type OverrideResult} from "@/lib/tuya-access-window";

const HISTORY=["EXPIRED","REVOKED"];
const SOURCE={booking:"Booking",standalone:"Manual",tuya:"Tuya app"};
type Dialog={kind:"new";createdAt:number}|{kind:"edit"|"delete"|"timing"|"reissue";entry:DoorCodeEntry};
type ActionResult={ok:boolean;message:string};
export function DoorAccessManager(){
  const [inventory,setInventory]=useState<DoorCodeInventory|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState("");
  const [search,setSearch]=useState(""),[filter,setFilter]=useState("current"),[reveal,setReveal]=useState<string[]>([]),[copied,setCopied]=useState<string|null>(null),[dialog,setDialog]=useState<Dialog|null>(null);
  const refresh=useCallback(async()=>{setLoading(true);setError("");setReveal([]);setCopied(null);try{setInventory(await listDoorCodes());}catch{setError("Couldn't load the passcode inventory. Try refreshing.");}finally{setLoading(false);}},[]);
  useEffect(()=>{let active=true;void listDoorCodes().then(value=>{if(active){setInventory(value);setLoading(false);}},()=>{if(active){setError("Couldn't load the passcode inventory. Try refreshing.");setLoading(false);}});return()=>{active=false;};},[]);
  async function perform(action:()=>Promise<ActionResult>){setBusy(true);setError("");setNotice("");try{const result=await action();if(!result.ok)return result;setDialog(null);setNotice(result.message);await refresh();return result;}catch{return {ok:false,message:"The operation could not be verified. Refresh before trying again."};}finally{setBusy(false);}}
  async function copyPin(entry:DoorCodeEntry){
    if(!entry.pin)return;
    try{await navigator.clipboard.writeText(entry.pin);setCopied(entry.key);setError("");window.setTimeout(()=>setCopied(key=>key===entry.key?null:key),1800);}
    catch{setReveal(list=>list.includes(entry.key)?list:[...list,entry.key]);setNotice("Clipboard unavailable. Select the revealed PIN to copy it.");}
  }
  const entries=inventory?.entries??[];
  const visible=entries.filter(e=>(filter==="all"||(filter==="history"?HISTORY.includes(e.status):!HISTORY.includes(e.status)))&&`${e.name} ${e.passwordName} ${e.bookingName??""} ${SOURCE[e.source]}`.toLowerCase().includes(search.trim().toLowerCase()));
  const writable=!!inventory?.writable;
  return <div className="space-y-4">
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3">
      <Card className="p-4"><p className="text-xs font-medium text-slate-500">In use / scheduled</p><p className="mt-1 text-2xl font-semibold text-slate-900">{entries.filter(e=>["IN_USE","SCHEDULED","CONFIRMED"].includes(e.status)).length}</p></Card>
      <Card className="p-4"><p className="text-xs font-medium text-slate-500">Pending / needs review</p><p className="mt-1 text-2xl font-semibold text-amber-700">{entries.filter(e=>!["IN_USE","SCHEDULED","CONFIRMED",...HISTORY].includes(e.status)).length}</p></Card>
      <Card className="col-span-2 p-4 sm:col-span-1"><p className="text-xs font-medium text-slate-500">Connection</p><p className="mt-2 text-sm font-semibold text-slate-900">{loading?"Checking…":inventory?.remoteAvailable?(writable?"Connected":"Connected • writes paused"):"Not available"}</p></Card>
    </div>
    {!loading&&!inventory?.remoteAvailable?<p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Tuya could not return the live list. Check <LinkButton href="/payment-settings#tuya-access" size="sm" variant="ghost">Door access settings</LinkButton> and refresh.</p>:null}
    {notice?<p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>:null}
    {error?<p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>:null}
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 p-4 sm:p-5">
        <div><h2 className="flex items-center gap-2 text-base font-semibold text-slate-900"><KeyIcon className="h-5 w-5 text-brand-700"/>Temporary passwords</h2><p className="mt-1 text-xs text-slate-500">All validity times are in Manila. PINs from the Tuya app cannot be retrieved.</p></div>
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap"><Button size="sm" disabled={busy||loading} onClick={()=>void refresh()}>Refresh</Button><Button size="sm" disabled={!writable||busy||loading} onClick={()=>void perform(syncDoorCodes).then(r=>{if(!r.ok)setError(r.message);})}>Retry sync</Button><Button size="sm" variant="primary" className="col-span-2" disabled={!writable||!inventory?.remoteAvailable||busy||loading} onClick={()=>setDialog({kind:"new",createdAt:Date.now()})}><PlusIcon className="h-4 w-4"/>New passcode</Button></div>
      </div>
      <div className="flex flex-wrap gap-2 border-b border-slate-100 px-4 py-3 sm:px-5"><div className="min-w-0 flex-1 basis-40"><Input aria-label="Find passcode" placeholder="Search guest or passcode name" value={search} onChange={e=>setSearch(e.target.value)}/></div><div className="w-28 sm:w-36"><Select aria-label="Filter passcodes" value={filter} onChange={e=>setFilter(e.target.value)}><option value="current">Current</option><option value="history">History</option><option value="all">All passcodes</option></Select></div></div>
      {loading?<p className="p-5 text-sm text-slate-500">Loading passcodes…</p>:!visible.length?<p className="p-5 text-sm text-slate-500">No matching passcodes.</p>:<ul className="divide-y divide-slate-100">{visible.map(entry=><li key={entry.key} className="grid grid-cols-2 items-start gap-x-3 gap-y-3 px-4 py-4 sm:px-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1.2fr)_minmax(0,1.3fr)_auto] lg:items-center">
        <div className="col-span-2 min-w-0 lg:col-span-1"><div className="flex flex-wrap items-center gap-2"><p className="break-words text-sm font-semibold text-slate-900">{entry.name}</p><span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">{SOURCE[entry.source]}</span></div><p className="mt-0.5 break-all text-xs text-slate-500">{entry.passwordName}</p>{entry.bookingName?<p className="text-xs text-slate-500">Linked booking: {entry.bookingName}</p>:null}</div>
        <div className="col-span-2 flex min-w-0 flex-wrap items-center justify-between gap-2 lg:col-span-1 lg:block"><span className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${["IN_USE","SCHEDULED","CONFIRMED"].includes(entry.status)?"bg-emerald-50 text-emerald-800":HISTORY.includes(entry.status)?"bg-slate-100 text-slate-600":"bg-amber-50 text-amber-800"}`}>{doorCodeLabel(entry.status)}</span><div className="flex flex-wrap items-center gap-1 text-sm lg:mt-1"><span className="font-mono text-slate-900">{entry.pin?(reveal.includes(entry.key)?entry.pin:"•••••••#"):"PIN unavailable"}</span>{entry.pin?<Button size="sm" variant="ghost" aria-label={reveal.includes(entry.key)?"Hide PIN":"Reveal PIN"} title={reveal.includes(entry.key)?"Hide PIN":"Reveal PIN"} onClick={()=>setReveal(list=>list.includes(entry.key)?list.filter(k=>k!==entry.key):[...list,entry.key])}><EyeIcon className="h-4 w-4"/></Button>:null}{entry.pin?<Button size="sm" variant="secondary" aria-label={copied===entry.key?"PIN copied":"Copy PIN"} onClick={()=>void copyPin(entry)}>{copied===entry.key?<CheckIcon className="h-4 w-4"/>:<CopyIcon className="h-4 w-4"/>}{copied===entry.key?"Copied":"Copy"}</Button>:null}</div></div>
        <div className="col-span-2 grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-600 lg:col-span-1 lg:block lg:bg-transparent lg:p-0"><p><span className="block font-medium lg:inline">From: </span>{entry.startAt?formatAccessTime(entry.startAt):"Not scheduled"}</p><p className="lg:mt-1"><span className="block font-medium lg:inline">Until: </span>{entry.endAt?formatAccessTime(entry.endAt):"Not scheduled"}</p>{entry.reason?<p className="col-span-2 text-amber-800 lg:mt-1">{entry.reason}</p>:null}</div>
        <div className="col-span-2 flex flex-wrap gap-2 border-t border-slate-100 pt-2 lg:col-span-1 lg:justify-end lg:border-0 lg:pt-0">{entry.canReissue?<Button size="sm" disabled={busy} onClick={()=>setDialog({kind:"reissue",entry})}>New booking code</Button>:null}{entry.canAdjustWindow?<Button size="sm" disabled={busy} onClick={()=>setDialog({kind:"timing",entry})}>Timing</Button>:null}{entry.canEdit?<Button size="sm" disabled={busy} onClick={()=>setDialog({kind:"edit",entry})}><EditIcon className="h-3.5 w-3.5"/>Edit</Button>:null}{entry.canDelete?<Button size="sm" variant="danger" disabled={busy} onClick={()=>setDialog({kind:"delete",entry})}><TrashIcon className="h-3.5 w-3.5"/>Delete</Button>:null}</div>
      </li>)}</ul>}
    </Card>
    {dialog&&inventory?<CodeDialog key={dialog.kind+(dialog.kind==="new"?"":dialog.entry.key)} dialog={dialog} inventory={inventory} busy={busy} close={()=>{if(!busy)setDialog(null);}} perform={perform}/>:null}
  </div>;
}
function CodeDialog({dialog,inventory,busy,close,perform}:{dialog:Dialog;inventory:DoorCodeInventory;busy:boolean;close:()=>void;perform:(action:()=>Promise<ActionResult>)=>Promise<ActionResult>}){
  const entry=dialog.kind==="new"?null:dialog.entry;
  const [name,setName]=useState(entry?.name??""),[pin,setPin]=useState(""),[start,setStart]=useState(entry?manilaLocalInput(entry.startAt):manilaLocalInput(new Date((dialog.kind==="new"?dialog.createdAt:0)+5*60_000).toISOString())),[end,setEnd]=useState(entry?manilaLocalInput(entry.endAt):manilaLocalInput(new Date((dialog.kind==="new"?dialog.createdAt:0)+2*3600_000).toISOString()));
  const [early,setEarly]=useState(()=>accessTimeDraft(entry?.startAt,entry?.earlyMinutes,inventory.checkInTime,"early")),[late,setLate]=useState(()=>accessTimeDraft(entry?.endAt,entry?.lateMinutes,inventory.checkOutTime,"late"));
  const [confirmed,setConfirmed]=useState(false),[error,setError]=useState("");
  const [warning,setWarning]=useState<Extract<OverrideResult,{status:"warning"}>|null>(null),[acceptWarning,setAcceptWarning]=useState(false);
  let invalidTiming=false;try{timeDraftOverride(early,inventory.checkInTime,"early");timeDraftOverride(late,inventory.checkOutTime,"late");}catch{invalidTiming=true;}
  async function save(){setError("");const input={name,pin,start,end,confirmed};let result:ActionResult;
    if(dialog.kind==="new")result=await perform(()=>createDoorCode(input));
    else if(dialog.kind==="reissue")result=await perform(()=>reissueDoorCode(dialog.entry.key,dialog.entry.version,confirmed));
    else if(dialog.kind==="delete")result=await perform(()=>deleteDoorCode(dialog.entry.key,dialog.entry.version,confirmed));
    else if(dialog.kind==="timing")result=await perform(async()=>{try{const outcome=await setTuyaAccessOverride(dialog.entry.key,timeDraftOverride(early,inventory.checkInTime,"early"),timeDraftOverride(late,inventory.checkOutTime,"late"),confirmed,acceptWarning?warning?.token:undefined);if(outcome.status==="warning"){setWarning(outcome);setAcceptWarning(false);return {ok:false,message:""};}if(outcome.status==="blocked"){setWarning(null);setAcceptWarning(false);return {ok:false,message:outcome.message};}return {ok:true,message:"Access window saved. Await lock confirmation."};}catch{return {ok:false,message:"The access window could not be verified. Refresh and try again."};}});
    else result=await perform(()=>editDoorCode(dialog.entry.key,dialog.entry.version,input));
    if(!result.ok&&result.message)setError(result.message);
  }
  const title=dialog.kind==="new"?"New temporary passcode":dialog.kind==="delete"?"Revoke passcode":dialog.kind==="reissue"?"Reissue booking passcode":dialog.kind==="timing"?"Edit booking access times":"Edit passcode";
  const needsPin=dialog.kind==="edit"&&entry?.source==="tuya";
  return <Modal open onClose={close} title={title} description={entry?.name??"Create access for a cleaner, guest or maintenance visitor."} dismissible={!busy} footer={<div className="flex flex-wrap justify-end gap-2"><Button disabled={busy} onClick={close}>Cancel</Button><Button variant={dialog.kind==="delete"?"danger":"primary"} loading={busy} disabled={!confirmed||invalidTiming||!!warning&&!acceptWarning||(dialog.kind==="new"||dialog.kind==="edit")&&(!name.trim()||needsPin&&!pin.trim()||(!entry||entry.source!=="booking")&&(!start||!end))} onClick={()=>void save()}>{dialog.kind==="delete"?"Revoke code":dialog.kind==="new"||dialog.kind==="reissue"?"Create code":warning?"Confirm warned access":"Save changes"}</Button></div>}>
    <div className="space-y-4">
      {dialog.kind==="reissue"?<p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">A new code will be requested for this booking using its existing access rules. It may take time for the lock to confirm.</p>:dialog.kind==="delete"?<p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">This requests deletion from the physical lock. The code is not considered revoked until Tuya confirms it. {entry?.source==="booking"?"The booking stays in the tracker; the code will not be automatically recreated.":"Anyone using this code may lose access."}</p>:dialog.kind==="timing"?<AccessTimeFields early={early} late={late} onEarly={draft=>{setEarly(draft);setWarning(null);setAcceptWarning(false);}} onLate={draft=>{setLate(draft);setWarning(null);setAcceptWarning(false);}} checkInTime={inventory.checkInTime} checkOutTime={inventory.checkOutTime} startAt={entry?.startAt} endAt={entry?.endAt} invalid={invalidTiming}/>:<><label className="block space-y-1 text-xs font-medium">Password name<Input maxLength={40} value={name} onChange={e=>setName(e.target.value)} placeholder="Guest, cleaner or maintenance name"/></label><label className="block space-y-1 text-xs font-medium">{dialog.kind==="edit"?"Replacement PIN":"Seven-digit PIN"}<Input inputMode="numeric" autoComplete="off" value={pin} onChange={e=>setPin(e.target.value)} maxLength={8} placeholder={needsPin?"Required (original unavailable)":dialog.kind==="edit"?"Leave blank to preserve PIN":"Leave blank to generate"}/></label>{entry?.source==="booking"?<p className="rounded-md bg-slate-50 p-3 text-xs text-slate-600">Booking-linked access dates stay unchanged here. Use Timing to adjust check-in or checkout access.</p>:<><label className="block space-y-1 text-xs font-medium">Valid from (Manila)<Input type="datetime-local" value={start} onChange={e=>setStart(e.target.value)}/></label><label className="block space-y-1 text-xs font-medium">Expires (Manila)<Input type="datetime-local" value={end} onChange={e=>setEnd(e.target.value)}/></label><p className="text-xs text-slate-500">Standalone access must fit outside guest access windows. Up to 31 days.</p></>}</>}
      <label className="flex gap-2 text-sm text-slate-700"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} className="mt-1 shrink-0"/>I confirm this change to door access and have checked any affected guests.</label>
      {warning?<AccessWarningPanel warnings={warning.warnings} confirmed={acceptWarning} onConfirm={setAcceptWarning}/>:null}
      {error?<p role="alert" className="rounded-md bg-red-50 p-2 text-sm text-red-800">{error}</p>:null}
    </div>
  </Modal>;
}
