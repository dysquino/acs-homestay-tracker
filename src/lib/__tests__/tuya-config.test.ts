import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
const db=vi.hoisted(()=>({tuyaLockConnection:{findUnique:vi.fn(),upsert:vi.fn(),update:vi.fn()},tuyaStayAccess:{count:vi.fn()}}));
const api=vi.hoisted(()=>({list:vi.fn(),create:vi.fn(),revoke:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:db}));
vi.mock("../data/access",()=>({requireSiteAccess:vi.fn(async()=>undefined)}));
vi.mock("../data/tuya-lifecycle",()=>({
  withTuyaLease:vi.fn(async(fn:()=>Promise<unknown>)=>fn()),
  requestTuyaSync:vi.fn(),enqueueTuyaAccess:vi.fn(),invalidateTuyaWindows:vi.fn(),
  loadTuyaPlans:vi.fn(),readTuyaAccess:vi.fn(),syncTuyaAccess:vi.fn(),
  acknowledgeManualRevocation:vi.fn(),requireActiveAccessConfirmation:vi.fn(),verifyManagedCodeForCopy:vi.fn(),
}));
vi.mock("../tuya-client",async importOriginal=>{
  const actual=await importOriginal<typeof import("../tuya-client")>();
  return {...actual,TuyaClient:vi.fn(function(){return api;})};
});
import { connectionSummary, decryptConnection, derivedKey, encryptConnection, getRuntimeTuyaConfig, selectKeySource } from "../data/tuya-config";
import { saveTuyaConnection, setTuyaConnectionEnabled, testTuyaConnection } from "../data/tuya-actions";
import type { TuyaLockConnection } from "@prisma/client";
const credentials={clientId:"synthetic-client",secret:"0123456789abcdef0123456789abcdef",deviceId:"synthetic-lock"};
let row:TuyaLockConnection|null;
beforeEach(()=>{
  vi.clearAllMocks();
  vi.stubEnv("SITE_PASSWORD","test-site-gate");
  vi.stubEnv("VERCEL_ENV","production");
  vi.stubEnv("TUYA_ALLOW_LOCAL_CONFIG","");
  vi.stubEnv("TUYA_LOCK_ENABLED","");
  vi.stubEnv("TUYA_CLIENT_ID","");
  vi.stubEnv("TUYA_CLIENT_SECRET","");
  vi.stubEnv("TUYA_DEVICE_ID","");
  vi.stubEnv("TUYA_PIN_KEY","");
  vi.stubEnv("VAPID_PRIVATE_KEY","");
  vi.stubEnv("CRON_SECRET","0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-abc");
  row=null;
  db.tuyaLockConnection.findUnique.mockImplementation(async()=>row);
  db.tuyaLockConnection.upsert.mockImplementation(async({create,update})=>{row=row?{...row,...update}:{...create,testedAt:null,updatedAt:new Date()};return row;});
  db.tuyaLockConnection.update.mockImplementation(async({data})=>{row={...row!,...data};return row;});
  db.tuyaStayAccess.count.mockResolvedValue(0);
  api.list.mockResolvedValue([{id:123}]);
});
afterEach(()=>vi.unstubAllEnvs());
describe("Encrypted dashboard Tuya configuration",()=>{
  it("uses the existing strong cron secret, with independent credential and PIN keys",()=>{
    expect(selectKeySource()).toBe("cron");
    const cipher=encryptConnection(credentials,"cron");
    expect(cipher).not.toContain(credentials.secret);expect(cipher).not.toContain(credentials.deviceId);
    expect(decryptConnection(cipher,"cron")).toEqual(credentials);
    expect(derivedKey("cron","connection")).not.toEqual(derivedKey("cron","pin"));
  });
  it("refuses weak or missing server roots and uses a valid VAPID fallback",()=>{
    vi.stubEnv("CRON_SECRET","short");
    expect(selectKeySource()).toBeNull();
    vi.stubEnv("VAPID_PRIVATE_KEY",Buffer.alloc(32,8).toString("base64url"));
    expect(selectKeySource()).toBe("vapid");
  });
  it("fails closed after source-key rotation",()=>{
    const value=encryptConnection(credentials,"cron");
    vi.stubEnv("CRON_SECRET","different-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    expect(()=>decryptConnection(value,"cron")).toThrow();
  });
  it("saves credentials encrypted without Vercel changes, without revealing secrets or enabling writes",async()=>{
    const status=await saveTuyaConnection(credentials);
    expect(row?.enabled).toBe(false);
    expect(row?.credentialCipher).not.toContain(credentials.secret);
    expect(status).toMatchObject({setupAvailable:true,credentialsReady:true,configured:false,hasSavedConnection:true,testedAt:null});
    expect(JSON.stringify(status)).not.toContain(credentials.secret);
    expect(await getRuntimeTuyaConfig()).toBeNull();
    expect((await getRuntimeTuyaConfig(true))?.secret).toBe(credentials.secret);
    expect(api.list).not.toHaveBeenCalled();expect(api.create).not.toHaveBeenCalled();
  });
  it("a read-only test does not enable control; activation is explicit and requires a recent test",async()=>{
    await saveTuyaConnection(credentials);
    await expect(setTuyaConnectionEnabled(true,true)).rejects.toThrow(/successful connection test/);
    const result=await testTuyaConnection();
    expect(result).toMatchObject({ok:true,count:1});
    expect(row?.testedAt).toBeTruthy();expect(row?.enabled).toBe(false);
    expect(api.create).not.toHaveBeenCalled();expect(api.revoke).not.toHaveBeenCalled();
    await expect(setTuyaConnectionEnabled(true,false)).rejects.toThrow(/confirmation/);
    const enabled=await setTuyaConnectionEnabled(true,true);
    expect(enabled.configured).toBe(true);expect(row?.enabled).toBe(true);
    await setTuyaConnectionEnabled(false,true);
    expect(await getRuntimeTuyaConfig()).toBeNull();
  });
  it("does not expose production credentials on Preview or allow saving there",async()=>{
    await saveTuyaConnection(credentials);
    vi.stubEnv("VERCEL_ENV","preview");
    expect(await getRuntimeTuyaConfig(true)).toBeNull();
    await expect(saveTuyaConnection(credentials)).rejects.toThrow(/only on production/);
    expect((await connectionSummary()).setupAvailable).toBe(false);
  });
  it("deployment-level kill switch wins over the stored setting",async()=>{
    await saveTuyaConnection(credentials);await testTuyaConnection();
    vi.stubEnv("TUYA_LOCK_ENABLED","false");
    await expect(setTuyaConnectionEnabled(true,true)).rejects.toThrow(/emergency/);
    expect(await getRuntimeTuyaConfig()).toBeNull();
    expect(await getRuntimeTuyaConfig(true)).toBeTruthy();
  });
  it("will not switch devices while managed door access remains",async()=>{
    await saveTuyaConnection(credentials);
    db.tuyaStayAccess.count.mockResolvedValue(1);
    await expect(saveTuyaConnection({...credentials,deviceId:"different-lock"})).rejects.toThrow(/existing lock/);
    expect((await getRuntimeTuyaConfig(true))?.deviceId).toBe(credentials.deviceId);
  });
});
