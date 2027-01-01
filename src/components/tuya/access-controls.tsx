"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { confirmTuyaManualRevocation, saveTuyaConnection, setTuyaConnectionEnabled, testTuyaConnection, prepareTuyaPasscode, refreshTuyaAccess, setTuyaAccessDefaults, setTuyaAccessOverride } from "@/lib/data/tuya-actions";
import { accessOverrideDay, accessOverrideTime, formatAccessTime } from "@/lib/tuya-access-window";
import type { TuyaAccessData, TuyaAccessView } from "@/lib/tuya-access-types";

const LABELS: Record<string,string> = {
  QUEUED:"Queued", CREATING:"Creating in Tuya", SYNCING:"Waiting for lock", CONFIRMED:"Verified by Tuya",
  CHECK_REQUIRED:"Needs verification", REVIEW:"Needs review", REVOKING:"Revocation pending", REVOKED:"Revoked", EXPIRED:"Expired",
};
export function accessStatusLabel(access?:TuyaAccessView) { return access ? LABELS[access.status] ?? "Needs review" : "Not managed by Tuya"; }

export function TuyaStayControls({bookingId,data,code,checkInTime,checkOutTime,refresh}:{bookingId:string;data:TuyaAccessData;code:string;checkInTime:string;checkOutTime:string;refresh:()=>Promise<void>}) {
  const access=data.stays[bookingId];
  const [early,setEarly]=useState(()=>accessOverrideTime(access?.earlyMinutes,checkInTime,"early"));
  const [late,setLate]=useState(()=>accessOverrideTime(access?.lateMinutes,checkOutTime,"late"));
  const [confirmWindow,setConfirmWindow]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [confirmation,setConfirmation]=useState("");
  const [manualRemoved,setManualRemoved]=useState(false);
  const locked=!!access && ["REVOKED","REVOKING","EXPIRED"].includes(access.status);
  let earlyDay="",lateDay="",invalidTime=false;
  try { earlyDay=accessOverrideDay(early,checkInTime,"early"); lateDay=accessOverrideDay(late,checkOutTime,"late"); }
  catch { invalidTime=true; }
  async function run(action:()=>Promise<unknown>){
    setBusy(true);setError("");setConfirmation("");
    try {await action(); setConfirmWindow(false);await refresh();setConfirmation("Updated. Refresh the stay if the lock is still syncing.");}
    catch{setError("The lock action could not be completed. Check access conflicts and Tuya status.");}
    finally{setBusy(false);}
  }
  return <div className="space-y-3 rounded-xl border border-slate-200 p-3">
    <div className="flex items-center justify-between gap-2">
      <p className="text-sm font-semibold text-slate-800">Tuya guest access</p>
      <span className={`rounded-full px-2 py-1 text-xs ${code&&access?.status==="CONFIRMED"?"bg-emerald-50 text-emerald-800":"bg-amber-50 text-amber-800"}`}>{accessStatusLabel(access)}</span>
    </div>
    {!data.configured ? <p className="text-xs text-slate-500">Tuya access is disabled or not configured. No new passwords will be created.</p> : null}
    {access?.passwordName?<p className="text-xs text-slate-600 break-words">Tuya password name: <span className="font-medium">{access.passwordName}</span></p>:null}
    {access?.startAt&&access.endAt ? <dl className="grid gap-1 text-xs text-slate-700">
      <div><dt className="inline font-medium">Valid from: </dt><dd className="inline">{formatAccessTime(access.startAt)}</dd></div>
      <div><dt className="inline font-medium">Expires: </dt><dd className="inline">{formatAccessTime(access.endAt)} (Manila time)</dd></div>
      {access.verifiedAt ? <div><dt className="inline font-medium">Last verified: </dt><dd className="inline">{formatAccessTime(access.verifiedAt)}</dd></div>:null}
    </dl>:null}
    {access?.reason?<p role="alert" className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">{access.reason}</p>:null}
    {access ? (code ? <div>
      <p className="text-xs text-slate-500">Verified guest passcode</p>
      <p className="mt-1 font-mono text-lg tracking-wider text-slate-900">{code}</p>
    </div>:<div className="space-y-1">
      {access.nominatedPasscode?<div className="rounded-md border border-amber-200 bg-amber-50 p-2"><p className="text-xs font-semibold text-amber-900">Nominated passcode (unverified)</p><p className="mt-1 font-mono text-lg tracking-wider text-slate-900">{access.nominatedPasscode}</p></div>:null}
      <p className="text-xs text-slate-500">No verified code. Do not send arrival access instructions yet.</p></div>):<p className="text-xs text-slate-500">New approved/imported stays queue automatically. Existing stays require explicit creation; manually saved codes are not replaced.</p>}
    {data.configured&&!locked?<>
      {access?<div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <label className="block space-y-1 text-xs font-medium text-slate-700">Early access start time
            <Input value={early} onChange={e=>setEarly(e.target.value)} type="time" step={60} />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-slate-500"><span>{early ? earlyDay || `Check-in day • standard ${checkInTime}` : "Automatic"}</span>{early ? <button type="button" className="font-medium text-brand-700 hover:underline" onClick={()=>setEarly("")}>Use automatic</button>:null}</div>
        </div>
        <div className="space-y-1">
          <label className="block space-y-1 text-xs font-medium text-slate-700">Late access end time
            <Input value={late} onChange={e=>setLate(e.target.value)} type="time" step={60} />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-slate-500"><span>{late ? lateDay || `Checkout day • standard ${checkOutTime}` : "Automatic"}</span>{late ? <button type="button" className="font-medium text-brand-700 hover:underline" onClick={()=>setLate("")}>Use automatic</button>:null}</div>
        </div>
        <p className="sm:col-span-2 text-xs text-slate-500">Manila time. Blank uses conditional defaults. Choose the standard check-in or checkout time to remove its buffer. A safe cleaning interval is required on turnover days.</p>
        {invalidTime?<p role="alert" className="sm:col-span-2 text-xs text-red-700">Choose a time within 12 hours before check-in or after checkout.</p>:null}
      </div>:null}
      {access?<label className="block text-xs text-slate-700"><input type="checkbox" checked={confirmWindow} onChange={e=>setConfirmWindow(e.target.checked)} className="mr-2"/> I confirm the revised guest access window.</label>:null}
      <div className="flex flex-wrap gap-2">
        {!access&&!code?<Button variant="primary" size="sm" loading={busy} onClick={()=>void run(()=>prepareTuyaPasscode(bookingId))}>Create Tuya passcode</Button>:null}
        {access?<><Button variant="primary" size="sm" loading={busy} disabled={!confirmWindow||invalidTime} onClick={()=>void run(()=>setTuyaAccessOverride(bookingId,early||null,late||null,confirmWindow))}>Save access window</Button>
        <Button size="sm" loading={busy} onClick={()=>void run(()=>refreshTuyaAccess())}>Verify / retry sync</Button></>:null}
      </div>
    </>:null}
    {data.configured && access?.status==="REVOKING"?<div className="space-y-2 border-t border-slate-200 pt-3">
      <p className="text-xs text-amber-800">If Tuya no longer returns the deleted record, verify removal on the actual lock/app before confirming.</p>
      <label className="block text-xs"><input type="checkbox" checked={manualRemoved} onChange={e=>setManualRemoved(e.target.checked)}/> I verified this specific code was removed in Tuya.</label>
      <Button size="sm" variant="danger" loading={busy} disabled={!manualRemoved} onClick={()=>void run(()=>confirmTuyaManualRevocation(bookingId,manualRemoved))}>Confirm manual revocation</Button>
    </div>:null}
    <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void refresh()}>Refresh status</Button>
    {error?<p role="alert" className="text-xs text-red-700">{error}</p>:null}
    {confirmation?<p className="text-xs text-emerald-700">{confirmation}</p>:null}
  </div>;
}

export function TuyaDefaults({initial}:{initial:TuyaAccessData}) {
  const [connection,setConnection]=useState(initial);
  const [clientId,setClientId]=useState("");
  const [secret,setSecret]=useState("");
  const [deviceId,setDeviceId]=useState("");
  const [showForm,setShowForm]=useState(!initial.hasSavedConnection);
  const [confirmSwitch,setConfirmSwitch]=useState(false);
  const [confirmBuffers,setConfirmBuffers]=useState(false);
  const [early,setEarly]=useState(String(initial.buffers.earlyMinutes));
  const [late,setLate]=useState(String(initial.buffers.lateMinutes));
  const [clean,setClean]=useState(String(initial.buffers.cleaningMinutes));
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const tested=!!connection.testedAt;
  async function run(action:()=>Promise<void>, error:string){
    setBusy(true);setMessage("");
    try{await action();}catch{setMessage(error);}finally{setBusy(false);}
  }
  return <div className="space-y-5 p-5">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">Tuya configuration</h3>
      <span className={`rounded-full px-2 py-1 text-xs ${connection.configured?"bg-emerald-50 text-emerald-800":"bg-slate-100 text-slate-600"}`}>{connection.configured?"Automation on":connection.credentialsReady?"Connected / writes off":"Not configured"}</span>
    </div>
    <p className="text-xs text-slate-600">Singapore cloud project. Credentials are saved encrypted on the server and cannot be revealed after saving. Anyone with this tracker&apos;s existing access code is a trusted administrator.</p>
    {connection.credentialError?<p role="alert" className="text-xs text-red-700">Saved credentials cannot be decrypted. Ask the deployment owner to restore the original server secret; do not overwrite the key.</p>:null}
    {connection.deviceLabel?<p className="text-xs font-medium text-slate-700">Saved lock: {connection.deviceLabel}</p>:null}
    {connection.setupAvailable ? <>
      {showForm && !connection.configured?<div className="space-y-3 rounded-xl border border-slate-200 p-3">
        <label className="block space-y-1 text-xs font-medium">Access ID / Client ID<Input value={clientId} onChange={e=>setClientId(e.target.value)} autoComplete="off" placeholder="From Tuya cloud project"/></label>
        <label className="block space-y-1 text-xs font-medium">Access Secret / Client Secret<Input value={secret} onChange={e=>setSecret(e.target.value)} type="password" autoComplete="new-password" placeholder="32-character secret"/></label>
        <label className="block space-y-1 text-xs font-medium">Door lock Device ID<Input value={deviceId} onChange={e=>setDeviceId(e.target.value)} autoComplete="off" placeholder="From Tuya All Devices"/></label>
        <p className="text-xs text-slate-500">Saving these values does not create, change or revoke any passcodes. Use only the ACs Homestay lock.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" loading={busy} disabled={!clientId.trim()||!secret.trim()||!deviceId.trim()} onClick={()=>void run(async()=>{
            const next=await saveTuyaConnection({clientId,secret,deviceId});setConnection(c=>({...c,...next}));setClientId("");setSecret("");setDeviceId("");setShowForm(false);setConfirmSwitch(false);setMessage("Encrypted configuration saved. Lock automation remains off.");
          },"Could not save. Check the three fields, secure storage, and that existing managed codes are not on a different lock.")}>Save encrypted configuration</Button>
          {connection.hasSavedConnection?<Button size="sm" disabled={busy} onClick={()=>{setShowForm(false);setSecret("");setClientId("");setDeviceId("");}}>Cancel</Button>:null}
        </div>
      </div>:!connection.configured?<Button size="sm" disabled={busy||connection.credentialError} onClick={()=>setShowForm(true)}>Edit Tuya configuration</Button>:null}
    </>:<p className="rounded-md bg-amber-50 p-3 text-xs text-amber-900">Secure server storage is unavailable in this environment. Credentials cannot be entered until a suitable deployment secret is available.</p>}
    {connection.credentialsReady?<div className="space-y-3">
      <Button size="sm" loading={busy} onClick={()=>void run(async()=>{const result=await testTuyaConnection();setConnection(c=>({...c,...result.connection}));setMessage(`Connection verified. Tuya returned ${result.count} temporary-password records. No lock changes made.`);},"Connection test failed. Check the API service, data center and saved credentials.")}>Test connection (read-only)</Button>
      {connection.testedAt?<p className="text-xs text-emerald-700">Last successful test: {formatAccessTime(connection.testedAt)}.</p>:null}
      {connection.hasSavedConnection && (!connection.emergencyDisabled||connection.configured)?<div className="rounded-xl border border-slate-200 p-3 space-y-2">
        <p className="text-sm font-medium">{connection.configured?"Pause automatic lock access":"Enable automatic lock access"}</p>
        <p className="text-xs text-slate-600">{connection.configured?"Pausing stops new passcodes and automatic updates. Existing guest codes may remain valid until expiry or manual revocation.":"Enable only after a controlled physical lock test, with every tracker administrator trusted. New confirmed bookings will automatically get scheduled codes. Existing stays are not bulk-created."}</p>
        <label className="block text-xs text-slate-700"><input type="checkbox" checked={confirmSwitch} onChange={e=>setConfirmSwitch(e.target.checked)} className="mr-2"/>{connection.configured?"I understand that existing access is not automatically revoked.":"I confirm the lock has been tested and all tracker admins are authorized for automatic guest access."}</label>
        <Button variant={connection.configured?"danger":"primary"} size="sm" loading={busy} disabled={!confirmSwitch||(!connection.configured&&(!tested||!connection.schedulerReady))} onClick={()=>void run(async()=>{const next=await setTuyaConnectionEnabled(!connection.configured,confirmSwitch);setConnection(c=>({...c,...next}));setConfirmSwitch(false);setShowForm(false);setMessage(next.configured?"Automatic lock access enabled.":"Automatic lock access paused.");},"Could not change automation. A recent successful connection test and explicit confirmation are required.")}>{connection.configured?"Pause automation":"Enable automation"}</Button>
      </div>:null}
      {!connection.schedulerReady?<p className="text-xs text-amber-800">Scheduled lock reconciliation is unavailable. Read-only testing still works, but automatic access cannot be enabled.</p>:null}
      {connection.emergencyDisabled?<p className="text-xs text-amber-800">A deployment-level lock pause is active. Read-only tests are still available.</p>:null}
    </div>:null}
    <div className="space-y-3 border-t border-slate-200 pt-4">
      <h3 className="text-sm font-semibold">Automatic guest access</h3>
      <p className="text-xs text-slate-600">A code is queued when a booking is confirmed, regardless of payment status. The early and late buffers apply only without an adjacent stay. Individual approved exceptions must preserve turnover time.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1 text-xs font-medium">Before check-in (min)<Input type="number" min={0} max={720} value={early} onChange={e=>setEarly(e.target.value)} disabled={!connection.configured}/></label>
        <label className="space-y-1 text-xs font-medium">After checkout (min)<Input type="number" min={0} max={720} value={late} onChange={e=>setLate(e.target.value)} disabled={!connection.configured}/></label>
        <label className="space-y-1 text-xs font-medium">Cleaning gap (min)<Input type="number" min={30} max={240} value={clean} onChange={e=>setClean(e.target.value)} disabled={!connection.configured}/></label>
      </div>
      {connection.configured?<><label className="block text-xs"><input type="checkbox" checked={confirmBuffers} onChange={e=>setConfirmBuffers(e.target.checked)} className="mr-2"/> I confirm the new default access windows.</label>
        <Button variant="primary" loading={busy} disabled={!confirmBuffers||!early||!late||!clean} onClick={()=>void run(async()=>{await setTuyaAccessDefaults({earlyMinutes:Number(early),lateMinutes:Number(late),cleaningMinutes:Number(clean)},confirmBuffers);setConfirmBuffers(false);setMessage("Settings saved. Existing windows will be rechecked.");},"Settings not saved. Check for conflicting stays.")}>Save buffers</Button></>:<p className="text-xs text-slate-500">Write access remains disabled until explicitly enabled.</p>}
    </div>
    {message?<p role="status" className="rounded-md bg-slate-50 p-2 text-xs text-slate-700">{message}</p>:null}
  </div>;
}
