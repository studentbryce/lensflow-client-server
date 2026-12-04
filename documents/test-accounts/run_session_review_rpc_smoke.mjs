// V2.1.5b.5.6c: genuine JWT review RPC smoke test. V2 fixtures only.
// Requires explicit opt-in. Never log tokens, passwords, links or response bodies.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const URL = 'https://dlkgkjhshybzhydfarhg.supabase.co';
assert.equal(process.env.LENSFLOW_ENABLE_SESSION_REVIEW_RPC_TEST, '1', 'Explicit opt-in required');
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
const cleanup = [];
const disposableUsers = [];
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

const marker='lensflow-rpc-'+run;
function errorIs(r,code,message,status){
 assert.ok(status.includes(r.status));assert.equal(r.data?.code,code);
 if(message)assert.equal(r.data?.message,message);
}
const businessDenied=(r,message)=>errorIs(r,'P0001',message,[400]);
const moderate=(token,id,status)=>rpc(token,'moderate_review',{p_review_id:id,p_status:status});
const edit=(token,id,rating=4,comment=marker)=>rpc(token,'update_pending_review',{p_review_id:id,p_rating:rating,p_comment:comment});
function changed(r,id,expected){
 assert.equal(r.status,200);assert.equal(r.data?.review_id,id);
 for(const [k,v] of Object.entries(expected))assert.equal(r.data[k],v);
}
async function insert(table,key,row){
 const id=row[key];assert.ok(id);
 cleanup.push({table,key,id});
 ok(await admin.from(table).insert(row),'Insert '+table);
}
async function review(photographer_id,client_id,service_id,status='pending'){
 const booking_id=randomUUID(),review_id=randomUUID();
 await insert('bookings','booking_id',{booking_id,photographer_id,client_id,service_id,booking_date:'2020-01-01',start_time:'09:00',end_time:'10:00',status:'completed',total_amount:0,notes:marker});
 await insert('reviews','review_id',{review_id,booking_id,photographer_id,client_id,rating:3,comment:marker,status});
 return review_id;
}
async function createUser(role){
 const email=marker+'-'+role+'@example.com',password='Aa1!'+randomBytes(24).toString('base64url');
 const u=ok(await admin.auth.admin.createUser({email,password,email_confirm:true,app_metadata:{lensflow_rpc_probe:run}}),'Create public probe user').user;
 assert.ok(u?.id&&!fixtures.some(f=>f[1]===u.id));
 disposableUsers.push({id:u.id,email,password});
 assert.equal(u.email,email);assert.equal(u.app_metadata?.lensflow_rpc_probe,run);
 await insert('profiles','user_id',{user_id:u.id,email,role,first_name:'Synthetic',last_name:'Probe'});
 return u.id;
}
async function snapshot(){
 const out={};
 for(const [table,key] of [['profiles','user_id'],['photographer_profiles','photographer_id'],['clients','client_id'],['services','service_id'],['bookings','booking_id'],['reviews','review_id'],['website_featured_reviews','review_id']]){
  out[table]=ok(await admin.from(table).select('*').order(key),'Snapshot '+table);
 }
 return out;
}
async function publicRows(token,name,tenant,ids){
 const r=await rpc(token,name,{p_photographer_id:tenant});assert.equal(r.status,200);assert.ok(Array.isArray(r.data));
 assert.deepEqual(r.data.map(x=>x.review_id).sort(),[...ids].sort());
 const keys=['review_id','photographer_id','rating','comment','created_at','display_name'];
 if(name==='get_featured_reviews')keys.push('display_order');
 for(const x of r.data){assert.deepEqual(Object.keys(x).sort(),keys.sort());assert.equal(x.photographer_id,tenant);assert.equal(x.display_name,'Synthetic P.');}
}
let before;
try{
 stage='trusted fixture inventory';const users=await inventory();
 stage='fixture password configuration';assert.ok(fixtures.every(f=>fixturePassword(f[0])));
 stage='original data snapshot';before=await snapshot();
 const sessions=[];
 for(const f of fixtures){
  stage=f[0]+' password sign-in';
  sessions.push(await signIn(f,users.find(u=>u.id===f[1])));
 }
 const [a,b,c,d]=sessions;const token=s=>s.session.access_token;
 const ta=fixtures[0][3],tb=fixtures[1][3];
 stage='create temporary private review fixtures';
 const clientA=before.clients.find(x=>x.user_id===fixtures[2][1]&&x.photographer_id===ta);
 const clientB=before.clients.find(x=>x.user_id===fixtures[3][1]&&x.photographer_id===tb);
 const serviceA=before.services.find(x=>x.photographer_id===ta),serviceB=before.services.find(x=>x.photographer_id===tb);
 assert.ok(clientA&&clientB&&serviceA&&serviceB);
 const ra=await review(ta,clientA.client_id,serviceA.service_id),rb=await review(tb,clientB.client_id,serviceB.service_id);
 await check('client A edits own pending review',async()=>changed(await edit(token(c),ra,4,'  '+marker+'  '),ra,{rating:4,comment:marker,status:'pending'}));
 await check('client B edits own pending review',async()=>changed(await edit(token(d),rb,5),rb,{rating:5,comment:marker,status:'pending'}));
 for(const [label,s,id] of [['A cross tenant',c,rb],['B cross tenant',d,ra]]){
  await check(label+' client edit denied',async()=>businessDenied(await edit(token(s),id),'Review not found, access denied, or review is no longer pending'));
 }
 await check('photographer cannot edit client review',async()=>businessDenied(await edit(token(a),ra),'Client profile not found'));
 for(const [label,s,id] of [['A cross tenant',a,rb],['B cross tenant',b,ra]]){
  await check(label+' moderation denied',async()=>businessDenied(await moderate(token(s),id,'approved'),'Review not found or access denied'));
 }
 await check('client cannot moderate',async()=>businessDenied(await moderate(token(c),ra,'approved'),'Photographer profile not found'));
 for(const rating of [0,6,null])await check('invalid rating '+rating,async()=>businessDenied(await edit(token(c),ra,rating),'Rating must be between 1 and 5'));
 await check('pending moderation status rejected',async()=>businessDenied(await moderate(token(a),ra,'pending'),'Invalid review moderation status'));
 await check('null moderation status rejected',async()=>errorIs(await moderate(token(a),ra,null),'23502',null,[400]));
 for(const [index,call] of [[0,t=>moderate(t,ra,'approved')],[2,t=>edit(t,ra)]]){
  const u=users.find(x=>x.id===fixtures[index][1]);
  for(const type of ['magiclink','recovery']){
   stage=fixtures[index][0]+' '+type+' sign-in';
   const s=await restricted(u,type);
   assert.notEqual(s.evidence.session_id,sessions[index].evidence.session_id);
   await check(fixtures[index][0]+' '+type+' RPC denied',async()=>rpcDenied(await call(token(s))));
   const fresh=ok(await s.c.auth.refreshSession(),'Refresh restricted').session;
   assert.equal(claims(fresh,u.id).session_id,s.evidence.session_id);
   await check(fixtures[index][0]+' refreshed '+type+' RPC denied',async()=>rpcDenied(await call(fresh.access_token)));
   ok(await s.c.auth.signOut({scope:'local'}),'Local sign-out');
  }
 }
 await check('anonymous moderation denied',async()=>forbidden(await moderate(null,ra,'approved')));
 await check('anonymous editing denied',async()=>forbidden(await edit(null,ra)));
 await check('negative tests leave reviews unchanged',async()=>{
  const r=ok(await admin.from('reviews').select('review_id,rating,comment,status').in('review_id',[ra,rb]),'Read probes');
  assert.equal(r.length,2);
  for(const x of r){assert.equal(x.status,'pending');assert.equal(x.comment,marker);assert.equal(x.rating,x.review_id===ra?4:5);}
 });
 await check('photographer A approves own review',async()=>changed(await moderate(token(a),ra,'approved'),ra,{status:'approved',rating:4}));
 await check('photographer B rejects own review',async()=>changed(await moderate(token(b),rb,'rejected'),rb,{status:'rejected',rating:5}));
 await check('approved review cannot be edited',async()=>businessDenied(await edit(token(c),ra),'Review not found, access denied, or review is no longer pending'));
 await check('rejected review cannot be edited',async()=>businessDenied(await edit(token(d),rb),'Review not found, access denied, or review is no longer pending'));
 for(const tenant of [ta,tb]){
  assert.equal(before.photographer_profiles.find(x=>x.photographer_id===tenant)?.published,false);
  for(const name of ['get_public_reviews','get_featured_reviews'])await check('unpublished '+tenant.slice(0,8)+' '+name+' hidden',async()=>publicRows(null,name,tenant,[]));
 }
 stage='isolated public fixture setup';
 const pu=await createUser('photographer'),cu=await createUser('client');
 const pp=randomUUID(),cp=randomUUID(),sp=randomUUID();
 await insert('photographer_profiles','photographer_id',{photographer_id:pp,user_id:pu,business_name:'Synthetic RPC Probe',slug:marker,email:marker+'-photographer@example.com',published:true});
 await insert('clients','client_id',{client_id:cp,user_id:cu,photographer_id:pp});
 await insert('services','service_id',{service_id:sp,photographer_id:pp,name:'Synthetic RPC Probe',duration_minutes:60,price:0});
 const approved=await review(pp,cp,sp,'approved');
 await review(pp,cp,sp,'pending');await review(pp,cp,sp,'rejected');
 await insert('website_featured_reviews','review_id',{photographer_id:pp,review_id:approved,display_order:1});
 await check('anonymous public reviews contain only approved synthetic review',async()=>publicRows(null,'get_public_reviews',pp,[approved]));
 await check('anonymous featured reviews contain approved synthetic review',async()=>publicRows(null,'get_featured_reviews',pp,[approved]));
 stage='restricted public reader sign-in';
 const restrictedReader=await restricted(users.find(x=>x.id===fixtures[0][1]),'magiclink');
 await check('restricted session public reviews allowed',async()=>publicRows(token(restrictedReader),'get_public_reviews',pp,[approved]));
 await check('restricted session featured reviews allowed',async()=>publicRows(token(restrictedReader),'get_featured_reviews',pp,[approved]));
 ok(await restrictedReader.c.auth.signOut({scope:'local'}),'Local sign-out');
 stage='synthetic photographer password sign-in';
 const synthetic=disposableUsers.find(x=>x.id===pu);
 const pc=make(pub);clients.push(pc);
 const ps=ok(await pc.auth.signInWithPassword({email:synthetic.email,password:synthetic.password}),'Synthetic sign-in').session;
 assert.ok(claims(ps,pu).amr?.some(x=>x.method==='password'));
 await check('synthetic owner rejects featured review via RPC',async()=>changed(await moderate(ps.access_token,approved,'rejected'),approved,{status:'rejected'}));
 await check('rejected featured review removed from table',async()=>{
  const r=ok(await admin.from('website_featured_reviews').select('review_id').eq('review_id',approved),'Featured check');assert.equal(r.length,0);
 });
 await check('rejected review hidden from public RPC',async()=>publicRows(null,'get_public_reviews',pp,[]));
 await check('rejected review hidden from featured RPC',async()=>publicRows(null,'get_featured_reviews',pp,[]));
 for(const [label,s,call] of [['photographer',a,t=>moderate(t,ra,'rejected')],['client',c,t=>edit(t,ra)]]){
  await check(label+' local sign-out',async()=>ok(await s.c.auth.signOut({scope:'local'}),'Sign-out'));
  await check(label+' revoked password RPC denied',async()=>{const r=await call(token(s));if(r.status===401)return;rpcDenied(r);});
 }
}catch{failed=true;console.error('FAIL: '+stage+'; cleanup follows.');}
finally{
 for(const item of cleanup.reverse()){
  try{
   ok(await admin.from(item.table).delete().eq(item.key,item.id),'Cleanup');
   assert.equal(ok(await admin.from(item.table).select(item.key).eq(item.key,item.id),'Verify cleanup').length,0);
  }catch{failed=true;console.error('CLEANUP REQUIRED: '+item.table+' '+item.id);}
 }
 for(const c of clients){try{const r=await c.auth.signOut({scope:'local'});if(r.error&&r.error.code!=='session_not_found'&&r.error.name!=='AuthSessionMissingError')throw new Error();}catch{failed=true;console.error('CLEANUP: local session sign-out failed');}}
 for(const u of disposableUsers.reverse()){
  try{
   const current=ok(await admin.auth.admin.getUserById(u.id),'Verify disposable identity').user;
   assert.equal(current.email,u.email);assert.equal(current.app_metadata?.lensflow_rpc_probe,run);
   ok(await admin.auth.admin.deleteUser(u.id),'Delete disposable identity');
  }catch{failed=true;console.error('CLEANUP REQUIRED: Auth identity '+u.id);}
 }
 try{await inventory();if(before)assert.deepEqual(await snapshot(),before);console.log('CLEANED: original fixture inventory and business rows preserved.');}catch{failed=true;console.error('CLEANUP: original fixture verification failed');}
}
console.log('Checks passed: '+passed);
if(failed)process.exitCode=1;
