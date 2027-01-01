import { describe, expect, it } from "vitest";
import { DEFAULT_ACCESS_BUFFERS, parsePropertyTime, planAccessWindows } from "../tuya-access-window";
const a = {id:"a",checkIn:"2027-01-10",checkOut:"2027-01-12"};
const b = {id:"b",checkIn:"2027-01-12",checkOut:"2027-01-14"};
function plan(stays: Parameters<typeof planAccessWindows>[0], healthy=true) {return planAccessWindows(stays,"2:00 PM","11:00 AM",DEFAULT_ACCESS_BUFFERS,healthy);}
function window(stays: Parameters<typeof planAccessWindows>[0],id="a",healthy=true){
  const result=plan(stays,healthy).get(id);
  if(!result?.ok)throw Error(result?.reason??"no plan");
  return result.window;
}
describe("Manila guest access windows",()=>{
  it("uses the 3-hour buffer on empty adjacent nights",()=>{
    const w=window([a]);
    expect(w.start.toISOString()).toBe("2027-01-10T03:00:00.000Z"); // 11AM Manila
    expect(w.end.toISOString()).toBe("2027-01-12T06:00:00.000Z"); // 2PM Manila
  });
  it("removes both conflicting default buffers at same-day turnover",()=>{
    expect(window([a,b],"a").end.toISOString()).toBe("2027-01-12T03:00:00.000Z");
    expect(window([a,b],"b").start.toISOString()).toBe("2027-01-12T06:00:00.000Z");
  });
  it("allows an early exception when at least one hour remains to clean",()=>{
    const w=window([a,{...b,earlyMinutes:120}],"b");
    expect(w.start.toISOString()).toBe("2027-01-12T04:00:00.000Z");
  });
  it("rejects overlapping overrides and insufficient cleaning gap for both guests",()=>{
    const p=plan([{...a,lateMinutes:90},{...b,earlyMinutes:90}]);
    expect(p.get("a")).toMatchObject({ok:false,reason:expect.stringMatching(/turnover/)});
    expect(p.get("b")?.ok).toBe(false);
  });
  it("does not allow an override toward a calendar-only or manual guest",()=>{
    expect(plan([{...a,unmanaged:true},{...b,earlyMinutes:60}]).get("b")?.ok).toBe(false);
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
