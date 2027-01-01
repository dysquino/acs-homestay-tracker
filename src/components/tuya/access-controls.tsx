"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { confirmTuyaManualRevocation, testTuyaConnection, prepareTuyaPasscode, refreshTuyaAccess, setTuyaAccessDefaults, setTuyaAccessOverride } from "@/lib/data/tuya-actions";
import { formatAccessTime } from "@/lib/tuya-access-window";
import type { TuyaAccessData, TuyaAccessView } from "@/lib/tuya-access-types";

const LABELS: Record<string,string> = {
  QUEUED:"Queued", CREATING:"Creating in Tuya", SYNCING:"Waiting for lock", CONFIRMED:"Verified by Tuya",
  CHECK_REQUIRED:"Needs verification", REVIEW:"Needs review", REVOKING:"Revocation pending", REVOKED:"Revoked", EXPIRED:"Expired",
};
export function accessStatusLabel(access?:TuyaAccessView) { return access ? LABELS[access.status] ?? "Needs review" : "Not managed by Tuya"; }

export function TuyaStayControls({bookingId,data,code,refresh}:{bookingId:string;data:TuyaAccessData;code:string;refresh:()=>Promise<void>}) {
  const access=data.stays[bookingId];
  const [early,setEarly]=useState(access?.earlyMinutes?.toString()??"");
  const [late,setLate]=useState(access?.lateMinutes?.toString()??"");
  const [key,setKey]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [confirmation,setConfirmation]=useState("");
  const [manualRemoved,setManualRemoved]=useState(false);
  const locked=!!access && ["REVOKED","REVOKING","EXPIRED"].includes(access.status);
  async function run(action:()=>Promise<unknown>){
    setBusy(true);setError("");setConfirmation("");
    try {await action(); setKey("");await refresh();setConfirmation("Updated. Refresh the stay if the lock is still syncing.");}
    catch{setError("The lock action could not be completed. Check the administrator key, access conflicts and Tuya status.");}
    finally{setBusy(false);}
  }
  return <div className="space-y-3 rounded-xl border border-slate-200 p-3">
    <div className="flex items-center justify-between gap-2">
      <p className="text-sm font-semibold text-slate-800">Tuya guest access</p>
      <span className={`rounded-full px-2 py-1 text-xs ${code&&access?.status==="CONFIRMED"?"bg-emerald-50 text-emerald-800":"bg-amber-50 text-amber-800"}`}>{accessStatusLabel(access)}</span>
    </div>
    {!data.configured ? <p className="text-xs text-slate-500">Tuya access is disabled or not configured. No new passwords will be created.</p> : null}
    {access?.startAt&&access.endAt ? <dl className="grid gap-1 text-xs text-slate-700">
      <div><dt className="inline font-medium">Valid from: </dt><dd className="inline">{formatAccessTime(access.startAt)}</dd></div>
      <div><dt className="inline font-medium">Expires: </dt><dd className="inline">{formatAccessTime(access.endAt)} (Manila time)</dd></div>
      {access.verifiedAt ? <div><dt className="inline font-medium">Last verified: </dt><dd className="inline">{formatAccessTime(access.verifiedAt)}</dd></div>:null}
    </dl>:null}
    {access?.reason?<p role="alert" className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">{access.reason}</p>:null}
    {access ? (code ? <div>
      <p className="text-xs text-slate-500">Verified guest passcode</p>
      <p className="mt-1 font-mono text-lg tracking-wider text-slate-900">{code}</p>
    </div>:<p className="text-xs text-slate-500">No verified code. Do not send arrival access instructions yet.</p>):<p className="text-xs text-slate-500">New approved/imported stays queue automatically. Existing stays require explicit creation; manually saved codes are not replaced.</p>}
    {data.configured&&!locked?<>
      {access?<div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-medium text-slate-700">Early access override (minutes)
          <Input value={early} onChange={e=>setEarly(e.target.value)} type="number" min={0} max={720} placeholder="Automatic" />
        </label>
        <label className="space-y-1 text-xs font-medium text-slate-700">Late access override (minutes)
          <Input value={late} onChange={e=>setLate(e.target.value)} type="number" min={0} max={720} placeholder="Automatic" />
        </label>
        <p className="sm:col-span-2 text-xs text-slate-500">Blank uses conditional defaults. Enter zero for standard times. On turnover days a safe cleaning interval is required.</p>
      </div>:null}
      <label className="block space-y-1 text-xs font-medium text-slate-700">Lock administrator key
        <Input type="password" autoComplete="off" value={key} onChange={e=>setKey(e.target.value)} placeholder="Enter only to make a change" />
      </label>
      <div className="flex flex-wrap gap-2">
        {!access&&!code?<Button variant="primary" size="sm" loading={busy} disabled={!key} onClick={()=>void run(()=>prepareTuyaPasscode(bookingId,key))}>Create Tuya passcode</Button>:null}
        {access?<><Button variant="primary" size="sm" loading={busy} disabled={!key} onClick={()=>void run(()=>setTuyaAccessOverride(bookingId,early===""?null:Number(early),late===""?null:Number(late),key))}>Save access window</Button>
        <Button size="sm" loading={busy} disabled={!key} onClick={()=>void run(()=>refreshTuyaAccess(key))}>Verify / retry sync</Button></>:null}
      </div>
    </>:null}
    {data.configured && access?.status==="REVOKING"?<div className="space-y-2 border-t border-slate-200 pt-3">
      <p className="text-xs text-amber-800">If Tuya no longer returns the deleted record, verify removal on the actual lock/app before confirming.</p>
      <label className="block text-xs"><input type="checkbox" checked={manualRemoved} onChange={e=>setManualRemoved(e.target.checked)}/> I verified this specific code was removed in Tuya.</label>
      <Input type="password" autoComplete="off" value={key} onChange={e=>setKey(e.target.value)} placeholder="Lock administrator key" aria-label="Lock admin key for revocation"/>
      <Button size="sm" variant="danger" loading={busy} disabled={!key||!manualRemoved} onClick={()=>void run(()=>confirmTuyaManualRevocation(bookingId,key,manualRemoved))}>Confirm manual revocation</Button>
    </div>:null}
    <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void refresh()}>Refresh status</Button>
    {error?<p role="alert" className="text-xs text-red-700">{error}</p>:null}
    {confirmation?<p className="text-xs text-emerald-700">{confirmation}</p>:null}
  </div>;
}

export function TuyaDefaults({initial}:{initial:TuyaAccessData}) {
  const [early,setEarly]=useState(String(initial.buffers.earlyMinutes));
  const [late,setLate]=useState(String(initial.buffers.lateMinutes));
  const [clean,setClean]=useState(String(initial.buffers.cleaningMinutes));
  const [key,setKey]=useState("");
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  return <div className="space-y-4 p-5">
    <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">Automatic guest access</h3>
    <span className="rounded-full bg-slate-100 px-2 py-1 text-xs">{initial.configured?"Configured":"Disabled / not configured"}</span></div>
    <p className="text-sm text-slate-600">A code is queued when a booking is confirmed, regardless of payment status. The early and late buffers apply only when there is no adjacent stay. Individual approved exceptions must preserve turnover time.</p>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="space-y-1 text-xs font-medium">Before check-in (min)<Input type="number" min={0} max={720} value={early} onChange={e=>setEarly(e.target.value)} disabled={!initial.configured}/></label>
      <label className="space-y-1 text-xs font-medium">After checkout (min)<Input type="number" min={0} max={720} value={late} onChange={e=>setLate(e.target.value)} disabled={!initial.configured}/></label>
      <label className="space-y-1 text-xs font-medium">Cleaning gap (min)<Input type="number" min={30} max={240} value={clean} onChange={e=>setClean(e.target.value)} disabled={!initial.configured}/></label>
    </div>
    {initial.credentialsReady?<><label className="block space-y-1 text-xs font-medium">Lock administrator key<Input type="password" autoComplete="off" value={key} onChange={e=>setKey(e.target.value)}/></label>
      <Button size="sm" loading={busy} disabled={!key} onClick={async()=>{setBusy(true);setMessage("");try{const result=await testTuyaConnection(key);setMessage(`Connection verified. Tuya returned ${result.count} temporary-password records. No changes made.`);setKey("");}catch{setMessage("Read-only connection test failed. Verify the API service, project and credentials.");}finally{setBusy(false);}}}>Test connection (read-only)</Button>
      {initial.configured?<Button variant="primary" loading={busy} disabled={!key||!early||!late||!clean} onClick={async()=>{
        setBusy(true);setMessage("");
        try{await setTuyaAccessDefaults({earlyMinutes:Number(early),lateMinutes:Number(late),cleaningMinutes:Number(clean)},key);setKey("");setMessage("Settings saved. Existing windows will be rechecked.");}
        catch{setMessage("Settings not saved. Verify the administrator key and check for conflicting stays.");}
        finally{setBusy(false);}
      }}>Save buffers</Button>:<p className="text-xs text-slate-500">Write access remains disabled.</p>}</>:<p className="text-xs text-slate-500">Live lock access must be explicitly configured and enabled by the owner.</p>}
    {message?<p role="status" className="text-xs text-slate-700">{message}</p>:null}
  </div>;
}
