import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";

/** Server-only explicit configuration. Never expose a signing key, device
 * credential, raw API response, or PIN in logs or the browser bundle. */
export type TuyaConfig = { clientId: string; secret: string; deviceId: string; pinKey: Buffer };
export const tuyaEnabled = () => process.env.TUYA_LOCK_ENABLED === "true";
export function getTuyaConfig(allowDisabled = false): TuyaConfig | null {
  if (!allowDisabled && !tuyaEnabled()) return null;
  const { TUYA_CLIENT_ID: clientId, TUYA_CLIENT_SECRET: secret, TUYA_DEVICE_ID: deviceId, TUYA_PIN_KEY: encoded } = process.env;
  if (!process.env.TUYA_ADMIN_KEY || process.env.TUYA_ADMIN_KEY.length < 24 || !process.env.CRON_SECRET || !process.env.SITE_PASSWORD || !clientId || !secret || Buffer.byteLength(secret) !== 32 || !deviceId || !/^[a-zA-Z0-9_-]+$/.test(deviceId) || !encoded) return null;
  const pinKey = Buffer.from(encoded, "base64");
  if (pinKey.length !== 32) return null;
  return { clientId, secret, deviceId, pinKey };
}
export const generatePin = () => String(randomInt(1_000_000, 10_000_000));
export function sealPin(pin: string, key: Buffer, bookingId: string): string {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(bookingId));
  const body = Buffer.concat([cipher.update(pin, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map(b => b.toString("base64")).join(".");
}
export function openPin(value: string, key: Buffer, bookingId: string) {
  const [iv, tag, body] = value.split(".").map(s => Buffer.from(s, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(bookingId)); decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}
export function signTuyaRequest(method: string, path: string, body: string, config: Pick<TuyaConfig, "clientId" | "secret">, timestamp: string, nonce: string, token = "") {
  const hash = createHash("sha256").update(body).digest("hex");
  return createHmac("sha256", config.secret).update(config.clientId + token + timestamp + nonce + [method, hash, "", path].join("\n")).digest("hex").toUpperCase();
}
export function encryptTuyaPin(pin: string, ticketKey: string, secret: string) {
  if (!/^\d{7}$/.test(pin) || !/^[0-9a-f]+$/i.test(ticketKey)) throw new Error("Invalid password ticket");
  const decrypt = createDecipheriv("aes-256-ecb", Buffer.from(secret, "utf8"), null);
  const key = Buffer.concat([decrypt.update(Buffer.from(ticketKey, "hex")), decrypt.final()]);
  if (key.length !== 16) throw new Error("Invalid password ticket");
  const encrypt = createCipheriv("aes-128-ecb", key, null);
  return Buffer.concat([encrypt.update(pin, "utf8"), encrypt.final()]).toString("hex").toUpperCase();
}
export type RemotePassword = { id?: number | string; password_id?: number | string; name?: string; phase?: number; delivery_status?: number; effective_time?: number; invalid_time?: number };
export class TuyaNotSent extends Error {
  constructor(){super("Tuya creation request was not sent");}
}
export class TuyaRejected extends Error {
  constructor(readonly vendorCode: number | undefined) { super("Tuya rejected the request"); }
}
export class TuyaClient {
  // Exact Singapore endpoint verified in the owner's API Explorer. Fixed
  // host prevents an environment typo from sending credentials elsewhere.
  private static origin = "https://openapi-sg.iotbing.com";
  private token?: string;
  constructor(private config: TuyaConfig, private fetcher: typeof fetch = fetch) {}
  private async request<T>(method: string, path: string, input?: object, token = ""): Promise<T> {
    const body = input ? JSON.stringify(input) : "";
    const t = String(Date.now()), nonce = randomUUID();
    const response = await this.fetcher(TuyaClient.origin + path, {
      method, body: body || undefined, cache: "no-store", signal: AbortSignal.timeout(7000),
      headers: { client_id: this.config.clientId, t, nonce, sign_method: "HMAC-SHA256", sign: signTuyaRequest(method, path, body, this.config, t, nonce, token),
        "Content-Type": "application/json", ...(token ? { access_token: token } : {}) },
    });
    if (!response.ok) throw new Error("Tuya request did not complete");
    const json = await response.json() as { success?: boolean; result?: T; code?: number };
    if (json.success !== true) throw new TuyaRejected(json.code);
    if (json.result === undefined) throw new Error("Unexpected Tuya response");
    return json.result;
  }
  private async call<T>(method: string, path: string, body?: object): Promise<T> {
    if (!this.token) {
      const token = await this.request<{ access_token: string }>("GET", "/v1.0/token?grant_type=1");
      if (!token.access_token) throw new Error("Tuya token missing");
      this.token = token.access_token;
    }
    return this.request<T>(method, path, body, this.token);
  }
  private get root() { return `/v1.0/devices/${encodeURIComponent(this.config.deviceId)}/door-lock`; }
  async list() {
    const valid = await this.call<RemotePassword[]>("GET", this.root + "/temp-passwords?valid=true");
    const invalid = await this.call<RemotePassword[]>("GET", this.root + "/temp-passwords?valid=false");
    if (!Array.isArray(valid) || !Array.isArray(invalid)) throw new Error("Unexpected Tuya password list");
    return [...new Map([...invalid, ...valid].map(p => [String(p.id ?? p.password_id), p])).values()];
  }
  get(id: string) { return this.call<RemotePassword>("GET", this.root + "/temp-password/" + encodeURIComponent(id)); }
  private async body(name: string, pin: string, start: Date, end: Date) {
    const ticket = await this.call<{ ticket_id: string; ticket_key: string }>("POST", this.root + "/password-ticket", {});
    if (!ticket.ticket_id || !ticket.ticket_key) throw new Error("Tuya password ticket missing");
    return { name, password: encryptTuyaPin(pin, ticket.ticket_key, this.config.secret), password_type: "ticket", ticket_id: ticket.ticket_id,
      effective_time: Math.floor(start.getTime()/1000), invalid_time: Math.floor(end.getTime()/1000), type: 0, time_zone: "Asia/Manila" };
  }
  async create(name: string, pin: string, start: Date, end: Date) {
    let body: Awaited<ReturnType<TuyaClient["body"]>>;
    try {body=await this.body(name,pin,start,end);} catch {throw new TuyaNotSent();}
    const result = await this.call<{ id: number | string }>("POST", this.root + "/temp-password", body);
    if (result.id == null || (typeof result.id === "number" && !Number.isSafeInteger(result.id)) || !/^\d+$/.test(String(result.id))) throw new Error("Tuya password ID missing");
    return String(result.id);
  }
  async modify(id: string, name: string, pin: string, start: Date, end: Date) {
    return this.call<boolean>("PUT", this.root + "/temp-passwords/" + encodeURIComponent(id) + "/modify-password", await this.body(name, pin, start, end));
  }
  async revoke(id: string) {
    return this.call<boolean>("DELETE", this.root + "/temp-passwords/" + encodeURIComponent(id));
  }
}
