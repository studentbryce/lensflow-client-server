import {verifySignature,TOLERANCE_SECONDS} from "./signature.ts";
import {assertSandboxEvent} from "../_shared/stripeMode.ts";

const now=Date.parse("2026-12-03T00:00:00Z");
const timestamp=Math.floor(now/1000);
const secret="whsec_"+"fixtureSecret";
const key="sk_test_"+"fixture";
const body=JSON.stringify({id:"evt_fixture",object:"event",type:"checkout.session.completed",livemode:false,created:timestamp,data:{object:{id:"cs_test_fixture"}}});
const enc=new TextEncoder();
async function sign(payload:string,time=timestamp,signingSecret=secret){
  const cryptoKey=await crypto.subtle.importKey("raw",enc.encode(signingSecret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const mac=await crypto.subtle.sign("HMAC",cryptoKey,enc.encode(time+"."+payload));
  const hex=Array.from(new Uint8Array(mac),v=>v.toString(16).padStart(2,"0")).join("");
  return "t="+time+",v1="+hex;
}
function eq(a:unknown,b:unknown){if(a!==b)throw Error("Unexpected result "+JSON.stringify([a,b]));}
async function reject(fn:()=>Promise<unknown>){let failed=false;try{await fn();}catch{failed=true;}eq(failed,true);}
async function verify(payload=body,header?:string,signingSecret=secret){
  return await verifySignature(payload,header??await sign(payload),signingSecret,key,now);
}
Deno.test("valid cryptographic signature",async()=>{const event=await verify() as {id:string};eq(event.id,"evt_fixture");});
Deno.test("tampered raw payload",async()=>{const header=await sign(body);await reject(()=>verify(body+" ",header));});
Deno.test("wrong signing secret",async()=>{const header=await sign(body);await reject(()=>verify(body,header,"whsec_wrongFixture"));});
Deno.test("forged signature",async()=>await reject(()=>verify(body,"t="+timestamp+",v1="+"0".repeat(64))));
Deno.test("missing signature",async()=>await reject(()=>verify(body,"")));
Deno.test("malformed signature",async()=>await reject(()=>verify(body,"invalid")));
Deno.test("missing v1 signature",async()=>await reject(()=>verify(body,"t="+timestamp+",v0="+"0".repeat(64))));
Deno.test("duplicate timestamps rejected",async()=>{const header=await sign(body);await reject(()=>verify(body,header+",t="+timestamp));});
Deno.test("expired signed timestamp",async()=>{const header=await sign(body,timestamp-TOLERANCE_SECONDS-1);await reject(()=>verify(body,header));});
Deno.test("future signed timestamp",async()=>{const header=await sign(body,timestamp+TOLERANCE_SECONDS+1);await reject(()=>verify(body,header));});
Deno.test("valid timestamp inside tolerance",async()=>{const header=await sign(body,timestamp-TOLERANCE_SECONDS+1);eq((await verify(body,header) as {id:string}).id,"evt_fixture");});
Deno.test("multiple v1 signatures permit rotation",async()=>{const header=await sign(body);eq((await verify(body,header+",v1="+"0".repeat(64)) as {id:string}).id,"evt_fixture");});
Deno.test("unknown signature fields tolerated",async()=>{const header=await sign(body);eq((await verify(body,header+",v0=fixture,destination=fixture") as {id:string}).id,"evt_fixture");});
Deno.test("signed malformed JSON rejected",async()=>{const bad="{invalid";const header=await sign(bad);await reject(()=>verify(bad,header));});
Deno.test("signed live event rejected at event boundary",async()=>{const live=JSON.stringify({...JSON.parse(body),livemode:true});const event=await verify(live) as {livemode:boolean};eq(event.livemode,true);await reject(async()=>assertSandboxEvent(event));});
Deno.test("signed sandbox event accepted at event boundary",async()=>{assertSandboxEvent(await verify() as {livemode:boolean});});
