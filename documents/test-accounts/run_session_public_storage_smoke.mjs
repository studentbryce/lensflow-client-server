// V2.1.5b.5.6e: genuine JWT public Storage and website smoke test. V2 fixtures only.
// Requires explicit opt-in. Never log tokens, passwords, links or response bodies.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const URL = 'https://dlkgkjhshybzhydfarhg.supabase.co';
assert.equal(process.env.LENSFLOW_ENABLE_SESSION_PUBLIC_STORAGE_TEST, '1', 'Explicit opt-in required');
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
const objects = new Map();
const disposableUsers=[];
const cleanup = [];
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
 const raw=await r.text();let data=null;try{data=raw?JSON.parse(raw):null;}catch{}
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

const png1=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64');
const png2=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC','base64');
const pngOpts={contentType:'image/png',cacheControl:'0',upsert:false};
function denial(r){
 assert.ok(r.error,'Expected Storage denial');
 const status=Number(r.error.statusCode??r.error.status);
 const code=String(r.error.code??r.error.error??'');
 assert.ok([401,403,404].includes(status)||['AccessDenied','Unauthorized','InvalidJWT','NoSuchKey','not_found','42501'].includes(code),'Unexpected Storage error category: '+status);
}
const marker='lensflow-public-'+run;
const specs=[
 ['photographer-website-media','hero','wrong'],
 ['photographer-website-media','about','wrong'],
 ['portfolio-media','portfolio',null],
 ['service-media','services','wrong']
];
const buckets=[...new Set(specs.map(x=>x[0]))];
function access(token,bucket){
 return createClient(URL,pub,{global:{headers:token?{Authorization:'Bearer '+token}:{}},auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}}).storage.from(bucket);
}
const privileged=bucket=>admin.storage.from(bucket);
function track(bucket,path){objects.set(bucket+'/'+path,{bucket,path});}
async function upload(s,bucket,path,body=png1,opts=pngOpts){track(bucket,path);return s.upload(path,body,opts);}
async function listed(s,path,expected){
 const i=path.lastIndexOf('/'),folder=path.slice(0,i),name=path.slice(i+1);
 const data=ok(await s.list(folder,{limit:100,search:name}),'List');
 assert.equal(data.some(x=>x.name===name),expected);
}
async function publicBytes(bucket,path,expected,token=null){
 const u=new globalThis.URL(access(null,bucket).getPublicUrl(path).data.publicUrl);
 assert.equal(u.origin,URL);u.searchParams.set('cacheNonce',randomUUID());
 const r=await fetch(u.toString(),{headers:token?{apikey:pub,Authorization:'Bearer '+token}:{},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
 assert.equal(r.status,200);assert.ok(Buffer.from(await r.arrayBuffer()).equals(expected),'Public bytes mismatch');
}
async function negativeWrites(label,s,bucket,path,expected){
 const attempt=path.slice(0,path.lastIndexOf('/')+1)+randomUUID()+'.png';
 await check(label+' upload denied',async()=>denial(await upload(s,bucket,attempt)));
 await check(label+' replace denied',async()=>{const r=await s.update(path,png2,pngOpts);if(r.error)denial(r);await publicBytes(bucket,path,expected);});
 await check(label+' delete denied',async()=>{const r=await s.remove([path]);if(r.error)denial(r);await listed(privileged(bucket),path,true);await publicBytes(bucket,path,expected);});
 await check(label+' listing hidden',async()=>{const i=path.lastIndexOf('/');const r=await s.list(path.slice(0,i),{limit:100,search:path.slice(i+1)});if(r.error)denial(r);else assert.ok(!r.data.some(x=>x.name===path.slice(i+1)));});
 await check(label+' failed upload absent',async()=>listed(privileged(bucket),attempt,false));
}
async function insert(table,key,row){
 cleanup.push({table,key,id:row[key]});ok(await admin.from(table).insert(row),'Insert '+table);
}
async function snapshot(){
 const out={};
 for(const [table,key] of [['profiles','user_id'],['photographer_profiles','photographer_id'],['website_settings','website_id'],['website_content','content_id'],['portfolio_items','portfolio_id'],['services','service_id'],['clients','client_id'],['reviews','review_id']]){
  out[table]=ok(await admin.from(table).select('*').order(key),'Snapshot '+table);
 }
 return out;
}
async function createPhotographer(){
 const email=marker+'@example.com',password='Aa1!'+randomBytes(24).toString('base64url');
 const u=ok(await admin.auth.admin.createUser({email,password,email_confirm:true,app_metadata:{lensflow_public_probe:run}}),'Create synthetic identity').user;
 assert.ok(u?.id&&!fixtures.some(f=>f[1]===u.id));
 disposableUsers.push({id:u.id,email});
 assert.equal(u.email,email);assert.equal(u.app_metadata?.lensflow_public_probe,run);
 await insert('profiles','user_id',{user_id:u.id,email,role:'photographer',first_name:'Synthetic',last_name:'Probe'});
 const photographer_id=randomUUID();
 await insert('photographer_profiles','photographer_id',{photographer_id,user_id:u.id,email,business_name:'Synthetic Website Probe',slug:marker,published:true});
 return {photographer_id,user:u};
}
async function visible(token,table,tenant,key,ids,columns=key){
 const r=await api(token,table+'?select='+columns+'&photographer_id=eq.'+tenant);
 rows(r,ids.length);assert.deepEqual(r.data.map(x=>x[key]).sort(),[...ids].sort());
 for(const row of r.data)assert.deepEqual(Object.keys(row).sort(),columns.split(',').sort());
}
let before;
const probes=[];
try{
 stage='trusted fixture inventory';const users=await inventory();
 stage='fixture password configuration';assert.ok(fixtures.every(f=>fixturePassword(f[0])));
 stage='public bucket preflight';
 for(const bucket of buckets)assert.equal(ok(await admin.storage.getBucket(bucket),'Bucket').public,true);
 stage='original dataset snapshot';before=await snapshot();
 assert.ok(before.photographer_profiles.every(x=>!x.published),'Existing photographers must remain unpublished');
 const sessions=[];
 for(const f of fixtures){stage=f[0]+' password sign-in';sessions.push(await signIn(f,users.find(u=>u.id===f[1])));}
 const [a,b,c]=sessions;const tok=s=>s.session.access_token;
 const tenant=fixtures[0][3];
 for(const [bucket,folder,invalid] of specs){
  const label=bucket+'/'+folder,root=tenant+'/'+folder+'/'+marker,path=root+'/owner.png';
  const A=access(tok(a),bucket);
  await check(label+' owner upload',async()=>ok(await upload(A,bucket,path),'Upload'));
  await check(label+' anonymous public retrieval',async()=>publicBytes(bucket,path,png1));
  await check(label+' other photographer public retrieval',async()=>publicBytes(bucket,path,png1,tok(b)));
  await check(label+' client public retrieval',async()=>publicBytes(bucket,path,png1,tok(c)));
  // Record existing portfolio SELECT gap as a compatibility finding, not an authorization pass.
  if(bucket==='portfolio-media'){
   stage=label+' portfolio SELECT compatibility';
   const i=path.lastIndexOf('/');const r=await A.list(path.slice(0,i),{limit:100,search:'owner.png'});
   if(r.error)denial(r);
   if(r.error||!r.data.some(x=>x.name==='owner.png'))console.log('FINDING: PS.01 owner portfolio listing unavailable');
   else console.log('OBSERVATION: PS.01 owner portfolio listing available');
   const update=await A.update(path,png2,pngOpts);
   if(update.error){denial(update);await publicBytes(bucket,path,png1);console.log('FINDING: PS.01 owner portfolio update denied');}
   else{await publicBytes(bucket,path,png2);console.log('OBSERVATION: PS.01 owner portfolio update allowed');}
   probes.push({bucket,path,expected:update.error?png1:png2,folder});
  }else{
   await check(label+' owner listing',async()=>listed(A,path,true));
   await check(label+' owner replacement',async()=>ok(await A.update(path,png2,pngOpts),'Update'));
   await check(label+' replacement bytes verified',async()=>publicBytes(bucket,path,png2));
   probes.push({bucket,path,expected:png2,folder});
  }
  const probe=probes.at(-1);
  for(const [name,jwt] of [['other photographer',tok(b)],['client',tok(c)],['anonymous',null]])await negativeWrites(label+' '+name,access(jwt,bucket),bucket,path,probe.expected);
  await check(label+' missing folder denied',async()=>denial(await upload(A,bucket,tenant+'/'+marker+'.png')));
  if(invalid)await check(label+' invalid folder denied',async()=>denial(await upload(A,bucket,tenant+'/'+invalid+'/'+marker+'.png')));
  await check(label+' invalid JWT upload denied',async()=>denial(await upload(access('invalid-token',bucket),bucket,root+'/invalid.png')));
 }
 const user=users.find(x=>x.id===fixtures[0][1]);
 for(const type of ['magiclink','recovery']){
  stage=type+' sign-in';const s=await restricted(user,type);
  assert.notEqual(s.evidence.session_id,a.evidence.session_id);
  for(const probe of probes){
   const {bucket,path,expected,folder}=probe;
   await negativeWrites(folder+' '+type,access(tok(s),bucket),bucket,path,expected);
   await check(folder+' '+type+' public retrieval',async()=>publicBytes(bucket,path,expected,tok(s)));
  }
  const fresh=ok(await s.c.auth.refreshSession(),'Restricted refresh').session;
  assert.equal(claims(fresh,user.id).session_id,s.evidence.session_id);
  for(const {bucket,path,expected,folder} of probes)await negativeWrites(folder+' refreshed '+type,access(fresh.access_token,bucket),bucket,path,expected);
  ok(await s.c.auth.signOut({scope:'local'}),'Local sign-out');
 }
 stage='synthetic published website fixture';
 const {photographer_id:pp}=await createPhotographer();
 const website_id=randomUUID(),content_id=randomUUID(),portfolio_id=randomUUID(),service_id=randomUUID();
 // Use synthetic public assets under the disposable photographer, never publish original tenants.
 const path=pp+'/hero/'+marker+'.png',bucket='photographer-website-media';
 ok(await upload(privileged(bucket),bucket,path),'Synthetic hero upload');
 const url=privileged(bucket).getPublicUrl(path).data.publicUrl;
 await insert('website_settings','website_id',{website_id,photographer_id:pp,hero_title:marker,hero_image_url:url});
 await insert('website_content','content_id',{content_id,photographer_id:pp,section:'about',title:marker,published:true});
 await insert('website_content','content_id',{content_id:randomUUID(),photographer_id:pp,section:'about',title:marker+' hidden',published:false});
 await insert('portfolio_items','portfolio_id',{portfolio_id,photographer_id:pp,title:marker,media_url:url,display_order:0,published:true});
 await insert('portfolio_items','portfolio_id',{portfolio_id:randomUUID(),photographer_id:pp,title:marker+' hidden',media_url:url,display_order:1,published:false});
 await insert('services','service_id',{service_id,photographer_id:pp,name:marker,duration_minutes:60,is_active:true});
 await insert('services','service_id',{service_id:randomUUID(),photographer_id:pp,name:marker+' inactive',duration_minutes:60,is_active:false});
 const resources=[['photographer_profiles','photographer_id',[pp],'photographer_id,slug,business_name'],['website_settings','website_id',[website_id],'website_id,hero_title,hero_image_url'],['website_content','content_id',[content_id],'content_id,title'],['portfolio_items','portfolio_id',[portfolio_id],'portfolio_id,title,media_url'],['services','service_id',[service_id],'service_id,name']];
 for(const [table,key,ids,columns] of resources)await check('anonymous published '+table+' filtered',async()=>visible(null,table,pp,key,ids,columns));
 // Explicitly record direct REST role discrepancy, not an assertion about the Express API.
 stage='authenticated service visibility observation';
 const sr=await api(tok(b),'services?select=service_id&photographer_id=eq.'+pp);
 assert.equal(sr.status,200);assert.ok(Array.isArray(sr.data));assert.ok(sr.data.every(x=>x.service_id===service_id));
 console.log(sr.data.length?'OBSERVATION: PS.02 authenticated unrelated visitor sees active service':'FINDING: PS.02 authenticated unrelated visitor sees no public service');
 await check('synthetic published hero publicly retrievable',async()=>publicBytes(bucket,path,png1));
 stage='unpublish disposable website';
 ok(await admin.from('photographer_profiles').update({published:false}).eq('photographer_id',pp),'Unpublish disposable profile');
 for(const [table,key,,columns] of resources)await check('anonymous unpublished '+table+' hidden',async()=>visible(null,table,pp,key,[],columns));
 await check('known public URL still retrievable after unpublishing',async()=>publicBytes(bucket,path,png1));
 for(const {bucket,path,expected,folder} of probes){
  const A=access(tok(a),bucket);
  if(bucket==='portfolio-media'){
   stage='portfolio owner delete compatibility';const r=await A.remove([path]);if(r.error)denial(r);
   const i=path.lastIndexOf('/');const list=ok(await privileged(bucket).list(path.slice(0,i),{limit:100,search:'owner.png'}),'Admin list');
   console.log(list.some(x=>x.name==='owner.png')?'FINDING: PS.01 owner portfolio deletion unavailable':'OBSERVATION: PS.01 owner portfolio deletion allowed');
  }else{
   // Keep one object per bucket for revocation checks; test deletion using a separate path.
   const del=path.slice(0,path.lastIndexOf('/')+1)+'delete.png';
   await check(folder+' owner deletion',async()=>{ok(await upload(A,bucket,del),'Upload delete probe');ok(await A.remove([del]),'Delete');await listed(privileged(bucket),del,false);});
  }
 }
 const fresh=ok(await a.c.auth.refreshSession(),'Password refresh').session;
 assert.equal(claims(fresh,user.id).session_id,a.evidence.session_id);
 await check('owner local sign-out',async()=>ok(await a.c.auth.signOut({scope:'local'}),'Sign-out'));
 for(const {bucket,path,expected,folder} of probes.filter(x=>x.bucket!=='portfolio-media')){
  await negativeWrites(folder+' revoked password',access(fresh.access_token,bucket),bucket,path,expected);
  await check(folder+' public retrieval after revocation',async()=>publicBytes(bucket,path,expected));
 }
}catch{failed=true;console.error('FAIL: '+stage+'; cleanup follows.');}
finally{
 for(const {bucket,path} of objects.values()){
  try{ok(await privileged(bucket).remove([path]),'Remove object');await listed(privileged(bucket),path,false);}
  catch{failed=true;console.error('CLEANUP REQUIRED: '+bucket+'/'+path);}
 }
 for(const item of cleanup.reverse()){
  try{ok(await admin.from(item.table).delete().eq(item.key,item.id),'Cleanup');assert.equal(ok(await admin.from(item.table).select(item.key).eq(item.key,item.id),'Verify cleanup').length,0);}
  catch{failed=true;console.error('CLEANUP REQUIRED: '+item.table+' '+item.id);}
 }
 for(const c of clients){try{const r=await c.auth.signOut({scope:'local'});if(r.error&&r.error.code!=='session_not_found'&&r.error.name!=='AuthSessionMissingError')throw new Error();}catch{failed=true;console.error('CLEANUP: local session sign-out failed');}}
 for(const u of disposableUsers.reverse()){
  try{const current=ok(await admin.auth.admin.getUserById(u.id),'Verify identity').user;assert.equal(current.email,u.email);assert.equal(current.app_metadata?.lensflow_public_probe,run);ok(await admin.auth.admin.deleteUser(u.id),'Delete identity');}
  catch{failed=true;console.error('CLEANUP REQUIRED: Auth identity '+u.id);}
 }
 try{await inventory();if(before)assert.deepEqual(await snapshot(),before);console.log('CLEANED: original fixture inventory and website rows preserved; tracked objects absent.');}
 catch{failed=true;console.error('CLEANUP: original fixture verification failed');}
}
console.log('Checks passed: '+passed);
if(failed)process.exitCode=1;
