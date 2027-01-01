import { describe, expect, it } from "vitest";
import { accessOverrideDay, accessOverrideMinutes, accessOverrideTime, accessTimeDraft, effectiveAccessTime, timeDraftOverride, DEFAULT_ACCESS_BUFFERS, parsePropertyTime, planAccessWindows } from "../tuya-access-window";
const a = {id:"a",checkIn:"2027-01-10",checkOut:"2027-01-12"};
const b = {id:"b",checkIn:"2027-01-12",checkOut:"2027-01-14"};
function plan(stays: Parameters<typeof planAccessWindows>[0], healthy=true) {return planAccessWindows(stays,"2:00 PM","11:00 AM",DEFAULT_ACCESS_BUFFERS,healthy);}
function window(stays: Parameters<typeof planAccessWindows>[0],id="a",healthy=true){
  const result=plan(stays,healthy).get(id);
  if(!result?.ok)throw Error(result?.reason??"no plan");
  return result.window;
}
describe("Manila guest access windows",()=>{
  it("uses 30-minute buffers on every safe stay",()=>{
    const w=window([a]);
    expect(w.start.toISOString()).toBe("2027-01-10T05:30:00.000Z"); // 1:30 PM Manila
    expect(w.end.toISOString()).toBe("2027-01-12T03:30:00.000Z"); // 11:30 AM Manila
  });
  it("retains 30-minute grace on both sides of a two-hour turnover",()=>{
    expect(window([a,b],"a").end.toISOString()).toBe("2027-01-12T03:30:00.000Z");
    expect(window([a,b],"b").start.toISOString()).toBe("2027-01-12T05:30:00.000Z");
  });
  it("allows an early exception when at least one hour remains to clean",()=>{
    const w=window([a,{...b,earlyMinutes:90}],"b");
    expect(w.start.toISOString()).toBe("2027-01-12T04:30:00.000Z");
  });
  it("requires exact administrator approval for short turnover on a manual change",()=>{
    const p=plan([{...a,lateMinutes:90},{...b,earlyMinutes:90}]);
    expect(p.get("a")).toMatchObject({ok:false,reason:expect.stringMatching(/turnover/)});
    expect(p.get("b")?.ok).toBe(false);
    const warning=p.get("b")?.warnings?.[0];expect(warning).toMatchObject({kind:"cleaning",minutes:0,approved:false});
    const approved=plan([{...a,lateMinutes:90},{...b,earlyMinutes:90,approvedWarnings:[warning!.key]}]);
    expect(approved.get("a")?.ok).toBe(true);expect(approved.get("b")?.ok).toBe(true);
    expect(plan([{...a,lateMinutes:120},{...b,earlyMinutes:90,approvedWarnings:[warning!.key]}]).get("b")?.ok).toBe(false);
  });
  it("allows a specific manual overlap only after confirmation; never automatic overlaps",()=>{
    const proposed=plan([a,{...b,earlyMinutes:180}]);const warning=proposed.get("b")?.warnings?.[0];expect(warning).toMatchObject({kind:"overlap",minutes:30,approved:false});
    const approved=plan([a,{...b,earlyMinutes:180,approvedWarnings:[warning!.key]}]);expect(approved.get("a")?.ok).toBe(true);expect(approved.get("b")?.ok).toBe(true);
    const legacy=planAccessWindows([a,b],"2:00 PM","11:00 AM",{earlyMinutes:180,lateMinutes:180,cleaningMinutes:60});
    expect(legacy.get("a")?.window?.end.toISOString()).toBe("2027-01-12T03:00:00.000Z");expect(legacy.get("b")?.window?.start.toISOString()).toBe("2027-01-12T06:00:00.000Z");
  });
  it("requires an additional warning for unverified calendar-only or manual guest access",()=>{
    const p=plan([{...a,unmanaged:true},{...b,earlyMinutes:60}]).get("b");expect(p?.ok).toBe(false);expect(p?.warnings?.some(w=>w.kind==="unverified")).toBe(true);
    expect(window([{...a,unmanaged:true},b],"b").start.toISOString()).toBe("2027-01-12T06:00:00.000Z");
  });
  it("does not add grace time when calendar is unavailable",()=>{
    expect(window([a],"a",false).start.toISOString()).toBe("2027-01-10T06:00:00.000Z");
    expect(window([a],"a",false).end.toISOString()).toBe("2027-01-12T03:00:00.000Z");
  });
  it("detects overlapping reservation dates",()=>{
    expect(plan([a,{...b,checkIn:"2027-01-11"}]).get("a")?.ok).toBe(false);
  });
  it("supports noon, midnight and 24-hour time; rejects invalid inputs",()=>{
    expect(parsePropertyTime("12:00 AM")).toBe("00:00");
    expect(parsePropertyTime("12:00 PM")).toBe("12:00");
    expect(parsePropertyTime("14:30")).toBe("14:30");
    expect(()=>parsePropertyTime("25:00")).toThrow();
    expect(()=>plan([{...a,earlyMinutes:721}])).toThrow();
  });
});

describe("admin Manila time overrides",()=>{
  it("converts actual clock times to the validated existing offsets",()=>{
    expect(accessOverrideMinutes("12:00","2:00 PM","early")).toBe(120);
    expect(accessOverrideMinutes("13:30","11:00 AM","late")).toBe(150);
    expect(accessOverrideTime(120,"2:00 PM","early")).toBe("12:00");
    expect(accessOverrideTime(150,"11:00 AM","late")).toBe("13:30");
    expect(accessOverrideMinutes("14:00","2:00 PM","early")).toBe(0);
    expect(accessOverrideMinutes(null,"2:00 PM","early")).toBeNull();
    expect(accessOverrideTime(null,"2:00 PM","early")).toBe("");
  });
  it("handles midnight explicitly, rejects wrong-side times or excessive overrides",()=>{
    expect(accessOverrideMinutes("23:30","1:00 AM","early")).toBe(90);
    expect(accessOverrideDay("23:30","1:00 AM","early")).toBe("Previous day");
    expect(accessOverrideMinutes("00:30","11:00 PM","late")).toBe(90);
    expect(accessOverrideDay("00:30","11:00 PM","late")).toBe("Following day");
    expect(()=>accessOverrideMinutes("15:00","2:00 PM","early")).toThrow();
    expect(()=>accessOverrideMinutes("10:30","11:00 AM","late")).toThrow();
    expect(()=>accessOverrideMinutes("24:00","11:00 AM","late")).toThrow();
    expect(()=>accessOverrideMinutes(180 as never,"11:00 AM","late")).toThrow();
  });
  it("time inputs still respect same-day turnaround constraints",()=>{
    const early=accessOverrideMinutes("13:00","2:00 PM","early");
    const late=accessOverrideMinutes("12:30","11:00 AM","late");
    expect(plan([{...a,lateMinutes:late},{...b,earlyMinutes:early}]).get("b")?.ok).toBe(false);
  });
});

describe("effective access time editor",()=>{
  it("shows actual automatic times while preserving automatic behavior on save",()=>{
    const start=accessTimeDraft("2027-01-13T03:00:00Z",null,"2:00 PM","early");
    const end=accessTimeDraft("2027-01-17T03:00:00Z",null,"11:00 AM","late");
    expect(start).toEqual({time:"11:00",automatic:true});expect(end).toEqual({time:"11:00",automatic:true});
    expect(timeDraftOverride(start,"2:00 PM","early")).toBeNull();expect(timeDraftOverride(end,"11:00 AM","late")).toBeNull();
    expect(timeDraftOverride({time:"12:30",automatic:false},"2:00 PM","early")).toBe("12:30");
  });
  it("uses explicit stored overrides and keeps the other side automatic",()=>{
    expect(accessTimeDraft("2027-01-13T03:00:00Z",60,"2:00 PM","early")).toEqual({time:"13:00",automatic:false});
    expect(timeDraftOverride({time:"13:00",automatic:true},"2:00 PM","early")).toBeNull();
    expect(effectiveAccessTime(null,"11:00 AM")).toBe("11:00");
    expect(()=>timeDraftOverride({time:"",automatic:false},"2:00 PM","early")).toThrow();
  });
});
