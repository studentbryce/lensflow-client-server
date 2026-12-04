// V2.1.5b.5.6b: genuine JWT database smoke test. V2 fixtures only.
// Requires explicit opt-in. Never log tokens, passwords, links or response bodies.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const URL = 'https://dlkgkjhshybzhydfarhg.supabase.co';
assert.equal(process.env.LENSFLOW_ENABLE_SESSION_DATABASE_TEST, '1', 'Explicit opt-in required');
assert.equal(process.env.SUPABASE_URL, URL, 'V2 target required');
const pub = process.env.SUPABASE_PUBLISHABLE_KEY;
const secret = process.env.SUPABASE_SECRET_KEY;
assert.ok(/^sb_publishable_[A-Za-z0-9_-]+$/.test(pub ?? ''), 'Publishable key required');
assert.ok(/^sb_secret_[A-Za-z0-9_-]+$/.test(secret ?? ''), 'Secret key required');
const make = key => createClient(URL, key, {auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const admin = make(secret);
const fixtures = [
 ['PHOTOGRAPHER_A','406e9fef-99c7-499f-a31c-a53e05e1865c','photographer','c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc'],
 ['PHOTOGRAPHER_B','0d062ade-8b4e-47c0-b388-cf5bed73da68','photographer','14d412f6-f636-4d99-890b-17c039a2fde6'],
 ['CLIENT_A','2cb4fcb6-92e6-4ef9-be2f-29556bf70808','client','c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc'],
 ['CLIENT_B','372518b6-6e4b-4444-8ef4-7795edc00fbc','client','14d412f6-f636-4d99-890b-17c039a2fde6'],
];
// Existing V2 fixture setup uses TEST_ACCOUNT_PASSWORD; per-account values override it.
const fixturePassword = name => process.env['LENSFLOW_TEST_'+name+'_PASSWORD'] || process.env.TEST_ACCOUNT_PASSWORD;
const clients = [];
const probes = new Map();
const run = randomUUID();
let passed=0, failed=false, stage='preflight';
function ok(r,label){if(r.error)throw new Error(label);return r.data;}
async function check(label,fn){stage=label;await fn();passed++;console.log('PASS: '+label);}
function claims(session,id){
 assert.equal(session?.user?.id,id);
 const c=JSON.parse(Buffer.from(session.access_token.split('.')[1],'base64url').toString('utf8'));
 assert.equal(c.sub,id);assert.equal(c.role,'authenticated');assert.equal(c.is_anonymous,false);
 assert.match(c.session_id,/^[0-9a-f-]{36}$/i);assert.ok(c.exp>Date.now()/1000);
 return c;
}
async function inventory(){
 const users=ok(await admin.auth.admin.listUsers({page:1,perPage:100}),'Inventory').users;
 assert.deepEqual(users.map(u=>u.id).sort(),fixtures.map(f=>f[1]).sort());
 assert.ok(users.every(u=>u.app_metadata?.lensflow_test_fixture===true));
 return users;
}
async function api(token,path,method='GET',body){
 const headers={apikey:pub,Accept:'application/json',Prefer:'return=representation'};
 if(token)headers.Authorization='Bearer '+token;
 if(body!==undefined)headers['Content-Type']='application/json';
 const r=await fetch(URL+'/rest/v1/'+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
 const raw=await r.text();let data=null;try{data=raw?JSON.parse(raw):null;}catch{/* Non-JSON responses retain the null fallback. */}
 return {status:r.status,data};
}
function rows(r,n){assert.ok(r.status>=200&&r.status<300);assert.ok(Array.isArray(r.data));assert.equal(r.data.length,n);}
function forbidden(r){assert.ok([401,403].includes(r.status));assert.equal(r.data?.code,'42501');}
function rpcDenied(r){forbidden(r);assert.equal(r.data?.message,'APPLICATION_SESSION_REQUIRED');}
const profile=id=>'profiles?select=user_id,role&user_id=eq.'+id;
const exception=id=>'availability_exceptions?select=exception_id,photographer_id,reason&exception_id=eq.'+id;
const rpc=(token,name,args={})=>api(token,'rpc/'+name,'POST',args);
function busy(token,id){return rpc(token,'get_booking_busy_times',{p_photographer_id:id,p_date:'2099-01-02'});}
async function signIn(f,user){
 const c=make(pub);clients.push(c);
 const password=fixturePassword(f[0]);
 const session=ok(await c.auth.signInWithPassword({email:user.email,password}),'Password sign-in').session;
 const evidence=claims(session,f[1]);assert.ok(evidence.amr?.some(x=>x.method==='password'));
 return {c,session,evidence};
}
async function restricted(user,type){
 const c=make(pub);clients.push(c);
 const link=ok(await admin.auth.admin.generateLink({type,email:user.email}),'Generate credential');
 assert.equal(link.user?.id,user.id);
 const session=ok(await c.auth.verifyOtp({type:type==='magiclink'?'email':'recovery',token_hash:link.properties.hashed_token}),'Redeem credential').session;
 const evidence=claims(session,user.id);
 assert.ok(!evidence.amr?.some(x=>x.method==='password'));
 return {c,session,evidence};
}
async function denied(token,id,probe,tenant,label){
 await check(label+' own profile hidden',async()=>rows(await api(token,profile(id)),0));
 await check(label+' own availability hidden',async()=>rows(await api(token,exception(probe)),0));
 await check(label+' own update denied',async()=>rows(await api(token,exception(probe),'PATCH',{reason:'unexpected'}),0));
 await check(label+' own delete denied',async()=>rows(await api(token,exception(probe),'DELETE'),0));
 const insertId=randomUUID();probes.set(insertId,tenant);
 await check(label+' own insert denied',async()=>forbidden(await api(token,'availability_exceptions','POST',{exception_id:insertId,photographer_id:tenant,exception_date:'2099-01-03',is_available:false,reason:run})));
 await check(label+' provisioning denied',async()=>rpcDenied(await rpc(token,'complete_account_signup')));
 await check(label+' booking RPC denied',async()=>rpcDenied(await busy(token,tenant)));
}
try{
 stage='trusted fixture inventory';
 const users=await inventory();
 stage='fixture password configuration';
 const missing=fixtures.filter(f=>!fixturePassword(f[0])).map(f=>f[0]);
 if(missing.length){console.error('Missing password configuration for: '+missing.join(', ')+'; set TEST_ACCOUNT_PASSWORD or the corresponding LENSFLOW_TEST_<ACCOUNT>_PASSWORD variables.');throw new Error('Missing fixture password configuration');}
 const sessions=[];
 for(const f of fixtures){
  stage=f[0]+' password sign-in';
  const u=users.find(x=>x.id===f[1]);const s=await signIn(f,u);sessions.push(s);
  await check(f[0]+' own profile',async()=>{const r=await api(s.session.access_token,profile(f[1]));rows(r,1);assert.equal(r.data[0].role,f[2]);});
  await check(f[0]+' other tenant profile hidden',async()=>rows(await api(s.session.access_token,profile(fixtures[f[0].endsWith('_A')?1:0][1])),0));
  await check(f[0]+' own booking RPC',async()=>{const r=await busy(s.session.access_token,f[3]);assert.equal(r.status,200);assert.ok(Array.isArray(r.data));});
  await check(f[0]+' other booking RPC denied',async()=>forbidden(await busy(s.session.access_token,fixtures[f[0].endsWith('_A')?1:0][3])));
 }
 const [a,b]=sessions;const tenant=fixtures[0][3],uid=fixtures[0][1],user=users.find(x=>x.id===uid);
 const probe=randomUUID();probes.set(probe,tenant);
 await check('owner insert',async()=>rows(await api(a.session.access_token,'availability_exceptions','POST',{exception_id:probe,photographer_id:tenant,exception_date:'2099-01-02',is_available:false,reason:run}),1));
 await check('owner update',async()=>rows(await api(a.session.access_token,exception(probe),'PATCH',{reason:run}),1));
 await check('other photographer read denied',async()=>rows(await api(b.session.access_token,exception(probe)),0));
 await check('other photographer update denied',async()=>rows(await api(b.session.access_token,exception(probe),'PATCH',{reason:'unexpected'}),0));
 await check('other photographer delete denied',async()=>rows(await api(b.session.access_token,exception(probe),'DELETE'),0));
 const crossId=randomUUID();probes.set(crossId,tenant);
 await check('other photographer insert denied',async()=>forbidden(await api(b.session.access_token,'availability_exceptions','POST',{exception_id:crossId,photographer_id:tenant,exception_date:'2099-01-04',is_available:false,reason:run})));
 await check('owner provisioning idempotent',async()=>{const r=await rpc(a.session.access_token,'complete_account_signup');assert.equal(r.status,200);assert.equal(r.data?.user_id,uid);});
 const renewed=ok(await a.c.auth.refreshSession(),'Password refresh').session;
 assert.equal(claims(renewed,uid).session_id,a.evidence.session_id);
 await check('refreshed password read',async()=>rows(await api(renewed.access_token,profile(uid)),1));
 for(const type of ['magiclink','recovery']){
  stage=type+' sign-in';
  const s=await restricted(user,type);assert.notEqual(s.evidence.session_id,a.evidence.session_id);
  await denied(s.session.access_token,uid,probe,tenant,type);
  const fresh=ok(await s.c.auth.refreshSession(),'Restricted refresh').session;
  assert.equal(claims(fresh,uid).session_id,s.evidence.session_id);
  await denied(fresh.access_token,uid,probe,tenant,type+' refreshed');
  await check(type+' local sign-out',async()=>ok(await s.c.auth.signOut({scope:'local'}),'Local sign-out'));
  await check(type+' revoked JWT read denied',async()=>{const r=await api(fresh.access_token,profile(uid));if(r.status===401)return;rows(r,0);});
 }
 await check('protected object unchanged',async()=>{const r=await api(renewed.access_token,exception(probe));rows(r,1);assert.equal(r.data[0].reason,run);});
 await check('owner delete',async()=>rows(await api(renewed.access_token,exception(probe),'DELETE'),1));
 await check('password local sign-out',async()=>ok(await a.c.auth.signOut({scope:'local'}),'Local sign-out'));
 await check('revoked password JWT read denied',async()=>{const r=await api(renewed.access_token,profile(uid));if(r.status===401)return;rows(r,0);});
 await check('revoked password provisioning denied',async()=>{const r=await rpc(renewed.access_token,'complete_account_signup');if(r.status===401)return;rpcDenied(r);});
 await check('invalid JWT denied',async()=>assert.equal((await api('invalid-token',profile(uid))).status,401));
 await check('anonymous private profile hidden',async()=>{const r=await api(null,profile(uid));if([401,403].includes(r.status))return;rows(r,0);});
}catch{failed=true;console.error('FAIL: '+stage+'; cleanup follows.');}
finally{
 for(const [id,tenant] of probes){
  try{
   // Only exact fresh UUIDs tracked before request; no broad deletion.
   ok(await admin.from('availability_exceptions').delete().eq('exception_id',id).eq('photographer_id',tenant),'Cleanup');
   const left=ok(await admin.from('availability_exceptions').select('exception_id').eq('exception_id',id),'Verify cleanup');
   assert.equal(left.length,0);
  }catch{failed=true;console.error('CLEANUP REQUIRED: availability exception '+id);}
 }
 for(const c of clients){try{const r=await c.auth.signOut({scope:'local'});if(r.error&&r.error.code!=='session_not_found'&&r.error.name!=='AuthSessionMissingError'){failed=true;console.error('CLEANUP: local session sign-out failed');}}catch{failed=true;console.error('CLEANUP: local session sign-out failed');}}
 try{await inventory();console.log('CLEANED: fixture inventory preserved; tracked probes checked.');}catch{failed=true;console.error('CLEANUP: fixture inventory verification failed');}
}
console.log('Checks passed: '+passed);
if(failed)process.exitCode=1;
