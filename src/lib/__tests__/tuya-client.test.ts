import { createCipheriv, createDecipheriv, createHash, createHmac } from "node:crypto";
import { describe,expect,it,vi } from "vitest";
import { TuyaClient, encryptTuyaPin, generatePin, openPin, sealPin, signTuyaRequest } from "../tuya-client";
const config={clientId:"synthetic-client",secret:"0123456789abcdef0123456789abcdef",deviceId:"test-device",pinKey:Buffer.alloc(32,7)};
const start=new Date("2099-01-10T03:00:00Z"),end=new Date("2099-01-12T06:00:00Z");
function fakeTicket(){
  const key=Buffer.from("abcdefghijklmnop");
  const aes=createCipheriv("aes-256-ecb",Buffer.from(config.secret),null);
  return {key,encrypted:Buffer.concat([aes.update(key),aes.final()]).toString("hex")};
}
describe("Tuya transport and PIN storage",()=>{
  it("generates seven-digit non-phone-derived PINs and authenticated ciphertext bound to the booking",()=>{
    const pin=generatePin();expect(pin).toMatch(/^\d{7}$/);
    const encrypted=sealPin(pin,config.pinKey,"booking");
    expect(encrypted).not.toContain(pin);
    expect(openPin(encrypted,config.pinKey,"booking")).toBe(pin);
    expect(()=>openPin(encrypted,config.pinKey,"wrong")).toThrow();
  });
  it("uses AES-256 for the ticket and AES-128 for the Wi-Fi password",()=>{
    const {key,encrypted}=fakeTicket();
    const pw=encryptTuyaPin("7654321",encrypted,config.secret);
    const aes=createDecipheriv("aes-128-ecb",key,null);
    expect(Buffer.concat([aes.update(Buffer.from(pw,"hex")),aes.final()]).toString()).toBe("7654321");
  });
  it("signs the exact HTTP method, body digest, canonical path and token",()=>{
    const payload='{"test":1}',path="/v1.0/test?valid=true",t="1700000000000",nonce="abc";
    const str=config.clientId+"token"+t+nonce+"POST\n"+createHash("sha256").update(payload).digest("hex")+"\n\n"+path;
    expect(signTuyaRequest("POST",path,payload,config,t,nonce,"token")).toBe(createHmac("sha256",config.secret).update(str).digest("hex").toUpperCase());
  });
  it("creates, modifies and revokes only the configured temporary password through signed calls",async()=>{
    const ticket=fakeTicket();
    const fake=vi.fn(async(url:string|URL|Request,init?:RequestInit)=>{
      const p=new URL(String(url));
      expect(p.origin).toBe("https://openapi-sg.iotbing.com");
      const body=init?.body?String(init.body):"";
      const h=new Headers(init?.headers);
      expect(h.get("sign")).toBe(signTuyaRequest(init?.method??"GET",p.pathname+p.search,body,config,h.get("t")!,h.get("nonce")!,h.get("access_token")??""));
      if (p.pathname==="/v1.0/token") return Response.json({success:true,result:{access_token:"test-token"}});
      if(p.pathname.endsWith("/password-ticket"))return Response.json({success:true,result:{ticket_id:"ticket",ticket_key:ticket.encrypted}});
      if(p.pathname.endsWith("/temp-password")&&init?.method==="POST"){
        const input=JSON.parse(body);
        expect(input).toMatchObject({name:"opaque-name",password_type:"ticket",ticket_id:"ticket",effective_time:+start/1000,invalid_time:+end/1000,type:0,time_zone:"Asia/Manila"});
        expect(input).not.toHaveProperty("phone");expect(body).not.toContain("7654321");
        return Response.json({success:true,result:{id:42}});
      }
      if(p.pathname.endsWith("/42/modify-password")||p.pathname.endsWith("/42"))return Response.json({success:true,result:true});
      if(p.pathname.endsWith("/temp-passwords"))return Response.json({success:true,result:[]});
      throw Error("unexpected route");
    });
    const client=new TuyaClient(config,fake as typeof fetch);
    expect(await client.create("opaque-name","7654321",start,end)).toBe("42");
    expect(await client.modify("42","opaque-name","7654321",start,end)).toBe(true);
    expect(await client.revoke("42")).toBe(true);
    expect(await client.list()).toEqual([]);
  });
});
