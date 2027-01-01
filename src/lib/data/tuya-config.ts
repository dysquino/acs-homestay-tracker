import "server-only";
import { hkdfSync } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getTuyaConfig as legacyConfig, openPin, sealPin, type TuyaConfig } from "@/lib/tuya-client";
import { ValidationError } from "@/lib/validation";

type ConfigDb = Pick<Prisma.TransactionClient,"tuyaLockConnection">;
export type TuyaCredentialInput = { clientId:string; secret:string; deviceId:string };
type KeySource = "tuya" | "cron" | "vapid";
const SALT = Buffer.from("acs-homestay/tuya/key-derivation/v1","utf8");
const AAD = "acs-homestay/tuya/connection/v1";
export function productionConfigAllowed() {
  return !!process.env.SITE_PASSWORD && (process.env.VERCEL_ENV==="production" || process.env.TUYA_ALLOW_LOCAL_CONFIG==="true");
}
function sourceMaterial(source:KeySource):Buffer|null {
  if(source==="tuya"){
    const val=Buffer.from(process.env.TUYA_PIN_KEY??"","base64");
    return val.length===32?val:null;
  }
  if(source==="cron"){
    const text=process.env.CRON_SECRET??"";
    // Refuse short/common human passwords. No actual entropy claim is made;
    // the deployment secret should have been generated randomly.
    return text.length>=32 && new Set(text).size>=12 ? Buffer.from(text) : null;
  }
  const txt=process.env.VAPID_PRIVATE_KEY??"";
  if(!/^[A-Za-z0-9_-]{43}=?$/.test(txt)) return null;
  const data=Buffer.from(txt,"base64url");
  return data.length===32?data:null;
}
export function selectKeySource():KeySource|null {
  return (["tuya","cron","vapid"] as const).find(s=>sourceMaterial(s)!==null)??null;
}
export function derivedKey(source:string,purpose:"connection"|"pin"):Buffer|null {
  if(!["tuya","cron","vapid"].includes(source))return null;
  const material=sourceMaterial(source as KeySource);
  if(!material)return null;
  return Buffer.from(hkdfSync("sha256",material,SALT,Buffer.from("tuya/"+purpose),32));
}
export function encryptConnection(input:TuyaCredentialInput,source:KeySource){
  const key=derivedKey(source,"connection");
  if(!key)throw new ValidationError("Secure credential storage is unavailable.");
  return sealPin(JSON.stringify(input),key,AAD);
}
export function decryptConnection(value:string,source:string):TuyaCredentialInput{
  const key=derivedKey(source,"connection");
  if(!key)throw new ValidationError("The encrypted credential key is unavailable.");
  const decoded:unknown=JSON.parse(openPin(value,key,AAD));
  return validateTuyaCredentials(decoded);
}
export function validateTuyaCredentials(value:unknown):TuyaCredentialInput{
  if(typeof value!=="object"||value===null)throw new ValidationError("Valid Tuya credentials are required.");
  const fields=value as Partial<TuyaCredentialInput>;
  if(typeof fields.clientId!=="string"||typeof fields.secret!=="string"||typeof fields.deviceId!=="string")throw new ValidationError("Valid Tuya credentials are required.");
  const clientId=fields.clientId.trim(),secret=fields.secret.trim(),deviceId=fields.deviceId.trim();
  if(!/^[A-Za-z0-9_-]{8,80}$/.test(clientId)||Buffer.byteLength(secret)!==32||! /^[A-Za-z0-9_-]{8,100}$/.test(deviceId)) throw new ValidationError("Check the Client ID, 32-character Client Secret, and Device ID.");
  return {clientId,secret,deviceId};
}
export async function readConnection(db:ConfigDb=prisma){
  if(!productionConfigAllowed())return null;
  return db.tuyaLockConnection.findUnique({where:{id:"default"}});
}
export async function getRuntimeTuyaConfig(allowDisabled=false,db:ConfigDb=prisma):Promise<TuyaConfig|null>{
  // Never let a preview use the production database's credentials. Explicit
  // legacy env configuration remains supported only outside Vercel preview.
  if(process.env.VERCEL_ENV && process.env.VERCEL_ENV!=="production")return null;
  const connection=await readConnection(db);
  if(!connection)return legacyConfig(allowDisabled);
  if(!allowDisabled&&(!connection.enabled||process.env.TUYA_LOCK_ENABLED==="false"))return null;
  try{
    const creds=decryptConnection(connection.credentialCipher,connection.keySource);
    const pinKey=derivedKey(connection.keySource,"pin");
    return pinKey?{...creds,pinKey}:null;
  }catch{return null;}
}
export async function connectionSummary(){
  const setupAvailable=productionConfigAllowed()&&selectKeySource()!==null;
  const row=await readConnection();
  const ready=await getRuntimeTuyaConfig(true);
  const active=await getRuntimeTuyaConfig();
  return {setupAvailable,credentialsReady:!!ready,configured:!!active,enabled:!!active,
    hasSavedConnection:!!row,testedAt:row?.testedAt?.toISOString()??null,
    deviceLabel:ready ? "••••"+ready.deviceId.slice(-4):null,
    emergencyDisabled:process.env.TUYA_LOCK_ENABLED==="false",
    schedulerReady:!!process.env.CRON_SECRET,
    credentialError:!!row&&!ready};
}
