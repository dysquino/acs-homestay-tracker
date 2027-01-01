"use client";
import {Input} from "@/components/ui/field";
import {accessOverrideDay,effectiveAccessTime,type AccessTimeDraft} from "@/lib/tuya-access-window";

type FieldProps={title:string;draft:AccessTimeDraft;onChange:(draft:AccessTimeDraft)=>void;standard:string;actual:string|null|undefined;side:"early"|"late"};
function TimeField({title,draft,onChange,standard,actual,side}:FieldProps){
  let day="";try{if(!draft.automatic&&draft.time)day=accessOverrideDay(draft.time,standard,side);}catch{/* parent shows validation */}
  return <div className="min-w-0 space-y-1.5">
    <label className="block space-y-1 text-xs font-medium text-slate-700">{title}<Input type="time" step={60} value={draft.time} onChange={event=>onChange({time:event.target.value,automatic:false})}/></label>
    <div className="flex min-h-5 flex-wrap items-center justify-between gap-1 text-xs text-slate-500"><span>{draft.automatic?"Automatic • recalculated on save":day||"Custom time"}</span>{!draft.automatic?<button type="button" className="font-medium text-brand-700 hover:underline" onClick={()=>onChange({time:effectiveAccessTime(actual,standard),automatic:true})}>Use automatic</button>:null}</div>
  </div>;
}
export function AccessTimeFields({early,late,onEarly,onLate,checkInTime,checkOutTime,startAt,endAt,invalid}:{early:AccessTimeDraft;late:AccessTimeDraft;onEarly:(draft:AccessTimeDraft)=>void;onLate:(draft:AccessTimeDraft)=>void;checkInTime:string;checkOutTime:string;startAt:string|null|undefined;endAt:string|null|undefined;invalid:boolean}){
  return <div className="grid gap-3 sm:grid-cols-2">
    <TimeField title="Access starts (check-in)" draft={early} onChange={onEarly} standard={checkInTime} actual={startAt} side="early"/>
    <TimeField title="Access expires (checkout)" draft={late} onChange={onLate} standard={checkOutTime} actual={endAt} side="late"/>
    <p className="sm:col-span-2 text-xs text-slate-500">Manila time. Edit either time to set a custom arrival or departure. Unchanged automatic times continue to follow availability and turnover rules.</p>
    {invalid?<p role="alert" className="sm:col-span-2 text-xs text-red-700">Choose a valid time within 12 hours before check-in or after checkout, or use automatic.</p>:null}
  </div>;
}
