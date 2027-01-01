"use client";
import type {OverrideWarning} from "@/lib/tuya-access-window";
export function AccessWarningPanel({warnings,confirmed,onConfirm}:{warnings:OverrideWarning[];confirmed:boolean;onConfirm:(value:boolean)=>void}){
  return <div role="alert" className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
    <div><p className="font-semibold">Review overlapping access or short turnover</p><p className="mt-1 text-xs">These exact conflicts require your approval. If two PINs overlap, both guests may be able to enter.</p></div>
    <ul className="space-y-2 list-disc pl-4 text-xs leading-relaxed">{warnings.map(w=><li key={w.key}>{w.message}</li>)}</ul>
    <label className="flex items-start gap-2 text-xs font-semibold"><input className="mt-0.5 h-4 w-4 shrink-0" type="checkbox" checked={confirmed} onChange={e=>onConfirm(e.target.checked)}/>I have checked the affected stays and accept these specific access risks.</label>
  </div>;
}
