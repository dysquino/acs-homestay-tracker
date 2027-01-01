import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { TuyaStayAccess } from "@prisma/client";
const mocks=vi.hoisted(()=>{
  const db={
    booking:{findMany:vi.fn(),findUnique:vi.fn()},
    dateBlock:{findMany:vi.fn()},homestaySettings:{findUnique:vi.fn()},
    stayPreparation:{findUnique:vi.fn()},
    tuyaAccessSettings:{findUnique:vi.fn()},
    tuyaAccessEvent:{create:vi.fn()},
    tuyaAccessLease:{createMany:vi.fn(),updateMany:vi.fn()},
    tuyaStayAccess:{findMany:vi.fn(),findUnique:vi.fn(),update:vi.fn(),create:vi.fn(),updateMany:vi.fn()},
  };
  const remote={list:vi.fn(),get:vi.fn(),create:vi.fn(),modify:vi.fn(),revoke:vi.fn()};
  return {db,remote};
});
vi.mock("@/lib/prisma",()=>({prisma:mocks.db}));
vi.mock("../data/airbnb-calendar",()=>({airbnbBlocks:vi.fn(async()=>({blocks:[],finished:[],status:{enabled:true,fetchedAt:"2099-01-01",error:null}}))}));
vi.mock("../tuya-client",async importOriginal=>{
  const actual=await importOriginal<typeof import("../tuya-client")>();
  return {...actual,TuyaClient:vi.fn(function(){return mocks.remote;})};
});
import { createStandaloneCredential, enqueueTuyaAccess, guestPasswordName, guestRemoteConflict, guestRemoteWarnings, readTuyaAccess, reconcilePendingEdit, reconcileStandalone, revokeLocked, stagePasscodeEdit, remoteConfirmed, remoteOverlaps, revokeBeforeBookingDelete, syncTuyaAccess, withTuyaLease } from "../data/tuya-lifecycle";
import { getTuyaConfig, openPin, sealPin, type TuyaClient } from "../tuya-client";

const booking={id:"b1",guestName:"Sample Guest",source:"AIRBNB",contactInfo:"+63 917 123 4567",checkIn:new Date("2099-01-10"),checkOut:new Date("2099-01-12")};
const start=new Date("2099-01-10T05:30:00Z"),end=new Date("2099-01-12T03:30:00Z");
function base():TuyaStayAccess {return {bookingId:"b1",isStandalone:false,approvedWarnings:[],pendingName:null,pendingPinCipher:null,pendingStartAt:null,pendingEndAt:null,deviceId:"synthetic-lock",remoteName:"acs-test",remoteId:null,pinCipher:null,status:"QUEUED",startAt:null,endAt:null,earlyMinutes:null,lateMinutes:null,verifiedAt:null,lastError:null,createdAt:new Date(),updatedAt:new Date()};}
let row:TuyaStayAccess;
function remote(phase=2){return {id:42,name:"acs-test",phase,effective_time:+start/1000,invalid_time:+end/1000};}
beforeEach(()=>{
  vi.clearAllMocks();
  vi.stubEnv("TUYA_LOCK_ENABLED","true");vi.stubEnv("TUYA_LOCK_INSTALLED","true");vi.stubEnv("TUYA_CLIENT_ID","test");
  vi.stubEnv("TUYA_CLIENT_SECRET","0123456789abcdef0123456789abcdef");vi.stubEnv("TUYA_DEVICE_ID","synthetic-lock");vi.stubEnv("TUYA_PIN_KEY",Buffer.alloc(32,7).toString("base64"));
  vi.stubEnv("TUYA_ADMIN_KEY","synthetic-admin-key-for-tests");vi.stubEnv("SITE_PASSWORD","synthetic");vi.stubEnv("CRON_SECRET","synthetic");
  row=base();
  const d=mocks.db;
  d.booking.findMany.mockResolvedValue([booking]);d.booking.findUnique.mockResolvedValue(booking);
  d.dateBlock.findMany.mockResolvedValue([]);d.homestaySettings.findUnique.mockResolvedValue(null);
  d.tuyaAccessSettings.findUnique.mockResolvedValue(null);d.stayPreparation.findUnique.mockResolvedValue(null);
  d.tuyaAccessLease.createMany.mockResolvedValue({count:1});d.tuyaAccessLease.updateMany.mockResolvedValue({count:1});
  d.tuyaStayAccess.findMany.mockImplementation(async()=>[row]);d.tuyaStayAccess.findUnique.mockImplementation(async()=>row);
  d.tuyaStayAccess.update.mockImplementation(async({data})=>{row={...row,...data};return row;});
  d.tuyaStayAccess.create.mockImplementation(async({data})=>{row={...base(),...data};return row;});
  mocks.remote.list.mockResolvedValue([]);mocks.remote.get.mockResolvedValue(remote());mocks.remote.create.mockResolvedValue("42");
  mocks.remote.modify.mockResolvedValue(true);mocks.remote.revoke.mockResolvedValue(true);
});
afterEach(()=>vi.unstubAllEnvs());
describe("Tuya booking lifecycle (mock lock; no network)",()=>{
  it("is disabled unless explicitly configured",async()=>{
    vi.stubEnv("TUYA_LOCK_ENABLED","false");
    expect(await syncTuyaAccess()).toMatchObject({skipped:expect.any(String)});
    expect(mocks.remote.create).not.toHaveBeenCalled();
  });
  it("re-reads the pause switch after the sync lease is acquired",async()=>{
    mocks.db.tuyaAccessLease.updateMany.mockImplementationOnce(async()=>{vi.stubEnv("TUYA_LOCK_ENABLED","false");return {count:1};});
    expect(await syncTuyaAccess()).toMatchObject({skipped:expect.any(String)});
    expect(mocks.remote.create).not.toHaveBeenCalled();
  });
  it("queues only new confirmed bookings, does not replace manually saved codes, and does not require payout",async()=>{
    mocks.db.tuyaStayAccess.findUnique.mockResolvedValue(null);
    await enqueueTuyaAccess(mocks.db as never,booking);
    expect(mocks.db.tuyaStayAccess.create).toHaveBeenCalledWith({data:expect.objectContaining({bookingId:"b1",deviceId:"synthetic-lock",remoteName:guestPasswordName(booking.guestName,booking.id)})});
    mocks.db.stayPreparation.findUnique.mockResolvedValue({doorPasscode:"manual"});
    mocks.db.tuyaStayAccess.create.mockClear();
    await enqueueTuyaAccess(mocks.db as never,booking);
    expect(mocks.db.tuyaStayAccess.create).not.toHaveBeenCalled();
  });
  it("creates one encrypted PIN, validates identity and exact window, then exposes only a seven-digit verified code",async()=>{
    await syncTuyaAccess();
    expect(mocks.remote.create).toHaveBeenCalledOnce();
    expect(mocks.remote.create).toHaveBeenCalledWith("acs-test",expect.stringMatching(/^[1-9]\d{6}$/),start,end);
    expect(row.status).toBe("CONFIRMED");expect(row.remoteId).toBe("42");
    const result=await readTuyaAccess();
    expect(result.passcodes.b1).toMatch(/^\d{7}#$/);
    expect(JSON.stringify(result.data)).not.toContain(row.pinCipher);
    await syncTuyaAccess();
    expect(mocks.remote.create).toHaveBeenCalledOnce();
  });
  it("creates the nominated phone PIN for a new direct stay",async()=>{
    mocks.db.booking.findUnique.mockResolvedValue({...booking,source:"DIRECT",contactInfo:"+63 917 123 0042"});
    await syncTuyaAccess();
    expect(mocks.remote.create).toHaveBeenCalledWith("acs-test","0000042",start,end);
    expect((await readTuyaAccess()).passcodes.b1).toBe("0000042#");
    mocks.db.booking.findUnique.mockResolvedValue({...booking,source:"DIRECT",contactInfo:"+63 917 123 9999"});
    await syncTuyaAccess();
    expect(mocks.remote.create).toHaveBeenCalledOnce();
    expect((await readTuyaAccess()).passcodes.b1).toBe("0000042#");
  });
  it("keeps random PINs for Airbnb and invalid direct contacts",async()=>{
    mocks.db.booking.findUnique.mockResolvedValue({...booking,source:"DIRECT",contactInfo:"guest0042@example.com"});
    await syncTuyaAccess();
    expect(mocks.remote.create).toHaveBeenCalledWith("acs-test",expect.stringMatching(/^[1-9]\d{6}$/),start,end);
  });
  it("uses random fallback instead of reusing another managed PIN",async()=>{
    mocks.db.booking.findUnique.mockResolvedValue({...booking,source:"DIRECT",contactInfo:"+63 917 123 0042"});
    mocks.db.tuyaStayAccess.findMany.mockImplementation(async(query)=>query?.where?.bookingId?.not ? [{bookingId:"b2",pinCipher:sealPin("0000042",getTuyaConfig()!.pinKey,"b2")}] : [row]);
    await syncTuyaAccess();
    expect(mocks.remote.create).toHaveBeenCalledWith("acs-test",expect.stringMatching(/^[1-9]\d{6}$/),start,end);
  });
  it("shows a nominated PIN to admins while keeping it out of verified guest messages",async()=>{
    expect((await readTuyaAccess()).data.stays.b1.nominatedPasscode).toBeNull();
    mocks.remote.get.mockResolvedValue(remote(1));
    await syncTuyaAccess();
    expect(row.status).toBe("SYNCING");
    const pending=await readTuyaAccess();
    expect(pending.passcodes).toEqual({});
    expect(pending.data.stays.b1.nominatedPasscode).toBe(mocks.remote.create.mock.calls[0][1]+"#");
    expect(pending.data.stays.b1.passwordName).toBe("acs-test");
    expect(JSON.stringify(pending.data)).not.toContain(row.pinCipher);
    mocks.remote.get.mockResolvedValue(remote());
    await syncTuyaAccess();
    const verified=await readTuyaAccess();
    expect(verified.passcodes.b1).toBe(pending.data.stays.b1.nominatedPasscode);
    expect(verified.data.stays.b1.nominatedPasscode).toBeNull();
  });
  it("uses a guest-readable label with a stable unique booking suffix",()=>{
    expect(guestPasswordName("Sample Guest","b1")).toMatch(/^Sample Guest-[0-9a-f]{16}$/);
    expect(guestPasswordName("  Sample\n Guest  ","b1")).toBe(guestPasswordName("Sample Guest","b1"));
    expect(guestPasswordName("Sample Guest","b1")).not.toBe(guestPasswordName("Sample Guest","b2"));
  });
  it("recovers an ambiguous create by opaque name and exact window without submitting a second creation",async()=>{
    mocks.remote.create.mockRejectedValue(new Error("timeout"));
    await syncTuyaAccess();
    expect(row.status).toBe("REVIEW");expect(row.pinCipher).toBeTruthy();
    expect((await readTuyaAccess()).data.stays.b1.nominatedPasscode).toBeNull();
    mocks.remote.list.mockResolvedValue([remote()]);
    await syncTuyaAccess();
    expect(row.remoteId).toBe("42");expect(row.status).toBe("CONFIRMED");expect(mocks.remote.create).toHaveBeenCalledOnce();
  });
  it("won't repeat an ambiguous create if Tuya has no verifiable matching record",async()=>{
    mocks.remote.create.mockRejectedValue(new Error("timeout"));
    await syncTuyaAccess();await syncTuyaAccess();
    expect(mocks.remote.create).toHaveBeenCalledOnce();expect(row.status).toBe("REVIEW");
  });
  it("blocks creation if another remote temporary password overlaps",async()=>{
    mocks.remote.list.mockResolvedValue([{...remote(),id:77,name:"other"}]);
    await syncTuyaAccess();
    expect(row.status).toBe("REVIEW");expect(mocks.remote.create).not.toHaveBeenCalled();
  });
  it("queues instead of evicting an existing credential when capacity is full",async()=>{
    mocks.remote.list.mockResolvedValue(Array.from({length:10},(_,i)=>({id:i+100,name:"other",phase:2,effective_time:+end/1000+7200,invalid_time:+end/1000+10800})));
    await syncTuyaAccess();expect(row.status).toBe("QUEUED");expect(mocks.remote.revoke).not.toHaveBeenCalled();expect(mocks.remote.create).not.toHaveBeenCalled();
  });
  it("reschedules the existing code rather than creating another",async()=>{
    const priorEnd=new Date(+end+3600_000);
    row={...row,status:"CHECK_REQUIRED",remoteId:"42",pinCipher:sealPin("7654321",getTuyaConfig()!.pinKey,"b1"),startAt:start,endAt:priorEnd};
    mocks.remote.get.mockResolvedValueOnce({...remote(),invalid_time:+priorEnd/1000}).mockResolvedValueOnce(remote());
    await syncTuyaAccess();
    expect(mocks.remote.modify).toHaveBeenCalledWith("42","acs-test","7654321",start,end);
    expect(mocks.remote.create).not.toHaveBeenCalled();expect(row.status).toBe("CONFIRMED");
  });
  it("does not provide a managed passcode when the feature is paused",async()=>{
    row={...row,status:"CONFIRMED",remoteId:"42",pinCipher:sealPin("7654321",getTuyaConfig()!.pinKey,"b1"),startAt:start,endAt:end,verifiedAt:new Date()};
    vi.stubEnv("TUYA_LOCK_ENABLED","false");
    expect((await readTuyaAccess()).passcodes).toEqual({});
    expect((await readTuyaAccess()).data.stays.b1.nominatedPasscode).toBeNull();
    // Revocation is not silently bypassed when the write switch is off.
    await expect(revokeBeforeBookingDelete("b1")).rejects.toThrow(/not deleted/);
    expect(mocks.remote.revoke).not.toHaveBeenCalled();
  });
  it("revokes by exact ID and requires the device to report deletion before allowing booking deletion",async()=>{
    row={...row,status:"CONFIRMED",remoteId:"42",pinCipher:sealPin("7654321",getTuyaConfig()!.pinKey,"b1"),startAt:start,endAt:end};
    mocks.remote.get.mockResolvedValueOnce(remote()).mockResolvedValueOnce(remote(0));
    await revokeBeforeBookingDelete("b1");
    expect(mocks.remote.revoke).toHaveBeenCalledWith("42");
    expect(row.status).toBe("REVOKED");expect(row.pinCipher).toBeNull();
  });
  it("keeps the booking when deletion is not confirmed, and retries without creating a replacement",async()=>{
    row={...row,status:"CONFIRMED",remoteId:"42",pinCipher:sealPin("7654321",getTuyaConfig()!.pinKey,"b1"),startAt:start,endAt:end};
    mocks.remote.get.mockResolvedValueOnce(remote()).mockResolvedValueOnce(remote(3));
    await expect(revokeBeforeBookingDelete("b1")).rejects.toThrow(/Booking was kept/);
    expect(row.status).toBe("REVOKING");expect((await readTuyaAccess()).passcodes).toEqual({});
    mocks.remote.get.mockResolvedValue(remote(0));await syncTuyaAccess();
    expect(row.status).toBe("REVOKED");expect(mocks.remote.create).not.toHaveBeenCalled();
  });
  it("requires separate owner confirmation before revoking a currently active credential",async()=>{
    row={...row,status:"CONFIRMED",remoteId:"42",startAt:new Date(Date.now()-60_000),endAt:new Date(Date.now()+60_000)};
    await expect(revokeBeforeBookingDelete("b1")).rejects.toThrow(/Confirm the change/);
    expect(mocks.remote.revoke).not.toHaveBeenCalled();
  });
  it("will not perform a mutation while the worker owns the lease",async()=>{
    mocks.db.tuyaAccessLease.updateMany.mockResolvedValue({count:0});
    const fn=vi.fn();await expect(withTuyaLease(fn)).rejects.toThrow(/syncing/);expect(fn).not.toHaveBeenCalled();
  });
  it("only accepts sent status and exact timestamps; excludes its own password from overlap check",()=>{
    expect(remoteConfirmed(remote(),start,end)).toBe(true);
    expect(remoteConfirmed(remote(1),start,end)).toBe(false);
    expect(remoteConfirmed({...remote(),delivery_status:3},start,end)).toBe(false);
    expect(remoteOverlaps(remote(),start,end,"42")).toBe(false);
    expect(remoteOverlaps(remote(),start,end,"other")).toBe(true);
  });
});

describe("standalone and edited door credentials",()=>{
  const client=()=>mocks.remote as unknown as TuyaClient;
  it("persists encrypted standalone creation intent before the lock write",async()=>{
    mocks.remote.create.mockImplementationOnce(async(name,pin)=>{
      expect(row.isStandalone).toBe(true);expect(row.status).toBe("CREATING");expect(row.remoteName).toBe(name);
      expect(readPin(row.pinCipher!,row.bookingId)).toBe(pin);expect(row.pinCipher).not.toContain(pin);return "42";
    });
    const id=await createStandaloneCredential(getTuyaConfig()!,client(),"Cleaner","1234567",start,end);
    expect(id).toMatch(/^standalone:/);expect(row.remoteId).toBe("42");expect(row.status).toBe("SYNCING");
    mocks.remote.get.mockResolvedValue({...remote(),name:row.remoteName});
    await reconcileStandalone(row,client(),new Date(),new Map());
    expect(row.status).toBe("CONFIRMED");expect((await readTuyaAccess()).data.stays[id]).toBeUndefined();
  });
  it("does not recreate an uncertain standalone password",async()=>{
    mocks.remote.create.mockRejectedValue(new Error("timeout"));
    await createStandaloneCredential(getTuyaConfig()!,client(),"Cleaner","1234567",start,end);
    expect(row.status).toBe("REVIEW");expect(row.pinCipher).toBeTruthy();
    await reconcileStandalone(row,client(),new Date(),new Map());
    expect(mocks.remote.create).toHaveBeenCalledOnce();expect(row.status).toBe("REVIEW");
    mocks.remote.list.mockResolvedValue([{...remote(),name:row.remoteName}]);mocks.remote.get.mockResolvedValue({...remote(),name:row.remoteName});
    await reconcileStandalone(row,client(),new Date(),new Map());expect(row.status).toBe("CONFIRMED");expect(row.remoteId).toBe("42");
  });
  it("stages a new revision and promotes only a verified exact remote edit",async()=>{
    row={...row,status:"CONFIRMED",remoteId:"42",pinCipher:sealPin("1234567",getTuyaConfig()!.pinKey,"b1"),startAt:start,endAt:end,verifiedAt:new Date()};
    mocks.remote.modify.mockImplementationOnce(async(id,name,pin)=>{
      expect(id).toBe("42");expect(row.status).toBe("EDITING");expect(row.pendingName).toBe(name);expect(readPin(row.pendingPinCipher!,"b1")).toBe(pin);
      mocks.remote.get.mockResolvedValue({...remote(1),name});return true;
    });
    await stagePasscodeEdit(row,client(),getTuyaConfig()!,"New guest label","7654321",start,end);
    expect(row.status).toBe("EDIT_SYNCING");expect((await readTuyaAccess()).passcodes).toEqual({});expect((await readTuyaAccess()).data.stays.b1.nominatedPasscode).toBe("7654321#");
    mocks.remote.get.mockResolvedValue({...remote(),name:row.pendingName});
    await reconcilePendingEdit(row,client());expect(row.status).toBe("CONFIRMED");expect(row.pendingName).toBeNull();expect((await readTuyaAccess()).passcodes.b1).toBe("7654321#");
    expect(mocks.remote.modify).toHaveBeenCalledOnce();
  });
  it("rejects edits when the exact remote validity window changed out of band",async()=>{
    row={...row,status:"CONFIRMED",remoteId:"42",pinCipher:sealPin("1234567",getTuyaConfig()!.pinKey,"b1"),startAt:start,endAt:end};
    mocks.remote.get.mockResolvedValue({...remote(),invalid_time:+end/1000+60});
    await expect(stagePasscodeEdit(row,client(),getTuyaConfig()!,"Renamed","7654321",start,end)).rejects.toThrow(/could not be verified/);
    expect(mocks.remote.modify).not.toHaveBeenCalled();expect(row.pendingName).toBeNull();
  });
  it("does not retry an ambiguous edit or expose a stale confirmed PIN",async()=>{
    row={...row,status:"CONFIRMED",remoteId:"42",pinCipher:sealPin("1234567",getTuyaConfig()!.pinKey,"b1"),startAt:start,endAt:end};
    mocks.remote.modify.mockRejectedValue(new Error("timeout"));
    await stagePasscodeEdit(row,client(),getTuyaConfig()!,"Renamed","7654321",start,end);await reconcilePendingEdit(row,client());
    expect(row.status).toBe("EDITING");expect(mocks.remote.modify).toHaveBeenCalledOnce();expect((await readTuyaAccess()).passcodes).toEqual({});
  });
  it("can revoke the exact pending revision without deleting its booking",async()=>{
    row={...row,status:"EDITING",remoteId:"42",pinCipher:sealPin("1234567",getTuyaConfig()!.pinKey,"b1"),pendingName:"new-label",pendingPinCipher:sealPin("7654321",getTuyaConfig()!.pinKey,"b1"),startAt:start,endAt:end};
    mocks.remote.get.mockResolvedValueOnce({...remote(),name:"new-label"}).mockResolvedValueOnce({...remote(0),name:"new-label"});
    expect(await revokeLocked(row,client())).toBe(true);expect(row.status).toBe("REVOKED");expect(row.pendingName).toBeNull();expect(row.pinCipher).toBeNull();
  });
  it("allows known staff access in the turnaround interval but never during guest access",async()=>{
    const adjacent={id:89,name:"cleaner",phase:2,effective_time:+end/1000,invalid_time:+end/1000+1800};
    mocks.db.tuyaStayAccess.findMany.mockResolvedValue([{isStandalone:true,remoteId:"89",remoteName:"cleaner",pendingName:null}]);
    expect(await guestRemoteConflict([adjacent],start,end,"42",60,"synthetic-lock")).toBe(false);
    expect(await guestRemoteConflict([{...adjacent,effective_time:+end/1000-60}],start,end,"42",60,"synthetic-lock")).toBe(true);
    expect(await guestRemoteConflict([{...adjacent,name:"unrecognized"}],start,end,"42",60,"synthetic-lock")).toBe(true);
  });
});
function readPin(cipher:string,id:string){return openPin(cipher,getTuyaConfig()!.pinKey,id);}

describe("precise remote overlap approvals",()=>{
  it("requires a manual acknowledgement and invalidates it when the remote validity changes",async()=>{
    const p={id:91,name:"Previous guest",phase:2,effective_time:+start/1000-3600,invalid_time:+start/1000+1800};
    const manual={bookingId:"b1",earlyMinutes:180,lateMinutes:null,approvedWarnings:[] as string[]};
    const warnings=await guestRemoteWarnings([p],start,end,"42",60,"synthetic-lock",manual);
    expect(warnings).toHaveLength(1);expect(warnings[0].message).toMatch(/30 min/);expect(warnings[0].approved).toBe(false);
    const approved={...manual,approvedWarnings:[warnings[0].key]};expect(await guestRemoteConflict([p],start,end,"42",60,"synthetic-lock",approved)).toBe(false);
    expect(await guestRemoteConflict([{...p,invalid_time:p.invalid_time+60}],start,end,"42",60,"synthetic-lock",approved)).toBe(true);
    expect(await guestRemoteConflict([p],start,end,"42",60,"synthetic-lock",{...approved,earlyMinutes:null})).toBe(true);
  });
});
