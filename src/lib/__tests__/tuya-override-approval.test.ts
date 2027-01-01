import {beforeEach,describe,expect,it,vi} from "vitest";
import {DEFAULT_ACCESS_BUFFERS,planAccessWindows} from "../tuya-access-window";
const m=vi.hoisted(()=>({auth:vi.fn(),cfg:vi.fn(),lease:vi.fn(),plans:vi.fn(),warnings:vi.fn(),row:vi.fn(),update:vi.fn(),invalidate:vi.fn(),audit:vi.fn(),sync:vi.fn(),property:vi.fn(),guests:vi.fn(),list:vi.fn()}));
vi.mock("../data/access",()=>({requireSiteAccess:m.auth}));
vi.mock("../data/tuya-config",()=>({getRuntimeTuyaConfig:m.cfg}));
vi.mock("@/lib/prisma",()=>({prisma:{homestaySettings:{findUnique:m.property},tuyaStayAccess:{findUniqueOrThrow:m.row,update:m.update},booking:{findMany:m.guests},tuyaAccessEvent:{create:m.audit}}}));
vi.mock("../data/tuya-lifecycle",()=>({acknowledgeManualRevocation:vi.fn(),enqueueTuyaAccess:vi.fn(),invalidateTuyaWindows:m.invalidate,loadTuyaPlans:m.plans,readTuyaAccess:vi.fn(),requestTuyaSync:m.sync,syncTuyaAccess:vi.fn(),requireActiveAccessConfirmation:(confirmed:boolean)=>{if(!confirmed)throw Error("Confirm first");},verifyManagedCodeForCopy:vi.fn(),withTuyaLease:m.lease,guestRemoteWarnings:m.warnings}));
vi.mock("../tuya-client",()=>({TuyaClient:vi.fn(function(){return {list:m.list};})}));
import {setTuyaAccessOverride} from "../data/tuya-actions";
const prev={id:"previous",checkIn:"2099-01-10",checkOut:"2099-01-12"};
let next={id:"next",checkIn:"2099-01-12",checkOut:"2099-01-14"};
beforeEach(()=>{
  vi.resetAllMocks();next={id:"next",checkIn:"2099-01-12",checkOut:"2099-01-14"};m.auth.mockResolvedValue(undefined);m.cfg.mockResolvedValue({deviceId:"fake"});m.lease.mockImplementation(fn=>fn());m.property.mockResolvedValue({checkInTime:"2:00 PM",checkOutTime:"11:00 AM"});m.row.mockResolvedValue({bookingId:"next",deviceId:"fake",earlyMinutes:null,lateMinutes:null,approvedWarnings:[],status:"SYNCING",remoteId:"42",isStandalone:false,startAt:new Date("2099-01-12T05:30:00Z")});m.guests.mockResolvedValue([{id:"previous",guestName:"Previous Guest"},{id:"next",guestName:"Next Guest"}]);m.list.mockResolvedValue([]);m.warnings.mockResolvedValue([]);
  m.plans.mockImplementation(async(candidate)=>planAccessWindows([prev,{...next,earlyMinutes:candidate?.earlyMinutes,lateMinutes:candidate?.lateMinutes,approvedWarnings:candidate?.approvedWarnings}],"2:00 PM","11:00 AM",DEFAULT_ACCESS_BUFFERS));
});
describe("explicit override confirmation",()=>{
  it("returns exact overlap warning without making any changes",async()=>{
    const response=await setTuyaAccessOverride("next","11:00",null,true);
    expect(response.status).toBe("warning");if(response.status!=="warning")throw Error("Expected warning");
    expect(response.warnings[0].message).toMatch(/Previous Guest.*Next Guest.*30 minutes/);
    expect(m.update).not.toHaveBeenCalled();expect(m.invalidate).not.toHaveBeenCalled();expect(m.sync).not.toHaveBeenCalled();
    const saved=await setTuyaAccessOverride("next","11:00",null,true,response.token);
    expect(saved.status).toBe("saved");expect(m.update).toHaveBeenCalledWith({where:{bookingId:"next"},data:{earlyMinutes:180,lateMinutes:null,approvedWarnings:[response.warnings[0].key]}});expect(m.sync).toHaveBeenCalledOnce();
  });
  it("does not reuse a confirmation after the selected time changes",async()=>{
    const response=await setTuyaAccessOverride("next","11:00",null,true);if(response.status!=="warning")throw Error("Expected warning");
    const changed=await setTuyaAccessOverride("next","11:15",null,true,response.token);expect(changed.status).toBe("warning");expect(m.update).not.toHaveBeenCalled();
  });
  it("saves harmless times directly and leaves the other side automatic",async()=>{
    const saved=await setTuyaAccessOverride("next","13:00",null,true);expect(saved.status).toBe("saved");expect(m.update).toHaveBeenCalledWith({where:{bookingId:"next"},data:{earlyMinutes:60,lateMinutes:null,approvedWarnings:[]}});
  });
  it("does not allow automatic overlap exceptions",async()=>{
    m.warnings.mockResolvedValue([{key:"remote-conflict",message:"Other code overlaps",approved:false}]);
    expect((await setTuyaAccessOverride("next",null,null,true)).status).toBe("blocked");expect(m.update).not.toHaveBeenCalled();
  });
});
