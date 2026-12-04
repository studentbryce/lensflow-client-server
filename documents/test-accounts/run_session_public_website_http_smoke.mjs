// V2.1.5b.5.6e.6: genuine JWT public website HTTP smoke test. V2 fixtures only.
// Requires explicit opt-in. Never log tokens, passwords, links or response bodies.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const URL = 'https://dlkgkjhshybzhydfarhg.supabase.co';
assert.equal(process.env.LENSFLOW_ENABLE_SESSION_PUBLIC_WEBSITE_HTTP_TEST, '1', 'Explicit opt-in required');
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
const disposableUsers=[];
const cleanup = [];
const run = randomUUID();
let passed=0, failed=false, stage='preflight';
function ok(r,label){if(r.error){const code=String(r.error.code??r.error.status??'unknown');console.error('Operation failed: '+label+'; code='+(/^[A-Za-z0-9_-]{1,80}$/.test(code)?code:'unknown'));throw new Error(label);}return r.data;}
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


const marker='lensflow-http-'+run;
const API='http://127.0.0.1:3001/api';
async function request(path,token=null){
 const r=await fetch(API+path,{headers:{Accept:'application/json',...(token?{Authorization:'Bearer '+token}:{})},redirect:'error',signal:AbortSignal.timeout(15000),cache:'no-store'});
 return {status:r.status,body:await r.json()};
}
function keys(obj,expected){
 assert.ok(obj&&typeof obj==='object'&&!Array.isArray(obj));
 assert.deepEqual(Object.keys(obj).sort(),expected.split(',').sort());
}
function success(r){assert.equal(r.status,200);keys(r.body,'success,data');assert.equal(r.body.success,true);return r.body.data;}
function error(r,status,code){assert.equal(r.status,status);keys(r.body,'success,error');assert.equal(r.body.success,false);keys(r.body.error,'code,message');assert.equal(r.body.error.code,code);}
async function insert(table,key,row){
 stage='insert disposable '+table;cleanup.push({table,key,id:row[key]});ok(await admin.from(table).insert(row),'Insert '+table);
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
 stage='create disposable Auth identity';const u=ok(await admin.auth.admin.createUser({email,password,email_confirm:true,app_metadata:{lensflow_public_http_probe:run}}),'Create synthetic identity').user;
 assert.ok(u?.id&&!fixtures.some(f=>f[1]===u.id));
 disposableUsers.push({id:u.id,email});
 stage='verify disposable Auth identity marker';assert.equal(u.email,email);assert.equal(u.app_metadata?.lensflow_public_http_probe,run);
 await insert('profiles','user_id',{user_id:u.id,email,role:'photographer',first_name:'Synthetic',last_name:'Probe'});
 const photographer_id=randomUUID();
 await insert('photographer_profiles','photographer_id',{photographer_id,user_id:u.id,email,business_name:'Synthetic Website Probe',slug:marker,published:true});
 return {photographer_id,user:u};
}

let before;
try{
 stage='trusted fixture inventory';const users=await inventory();
 assert.ok(fixturePassword(fixtures[1][0]));
 await check('local Express health',async()=>assert.equal((await request('/health')).status,200));
 stage='original dataset snapshot';before=await snapshot();
 assert.ok(before.photographer_profiles.every(x=>!x.published));
 await check('original unpublished directory empty',async()=>assert.deepEqual(success(await request('/public/photographers')),[]));
 stage='disposable website creation';const {photographer_id:pp}=await createPhotographer();
 const website_id=randomUUID(),content_id=randomUUID(),portfolio_id=randomUUID(),service_id=randomUUID();
 const asset='https://example.com/'+marker+'.png';
 await insert('website_settings','website_id',{website_id,photographer_id:pp,hero_title:marker,hero_image_url:asset});
 await insert('website_content','content_id',{content_id,photographer_id:pp,section:'about',title:marker,published:true});
 await insert('website_content','content_id',{content_id:randomUUID(),photographer_id:pp,section:'about',title:marker+' hidden',published:false});
 await insert('portfolio_items','portfolio_id',{portfolio_id,photographer_id:pp,title:marker,media_url:asset,display_order:0,published:true});
 await insert('portfolio_items','portfolio_id',{portfolio_id:randomUUID(),photographer_id:pp,title:marker+' hidden',media_url:asset,display_order:1,published:false});
 await insert('services','service_id',{service_id,photographer_id:pp,name:marker,duration_minutes:60,price:10,is_active:true});
 await insert('services','service_id',{service_id:randomUUID(),photographer_id:pp,name:marker+' inactive',duration_minutes:60,is_active:false});
 const site='/public/websites/'+marker;
 let baseline;
 await check('anonymous published website',async()=>{baseline=success(await request(site));keys(baseline,'profile,settings,about,portfolio,reviews,allReviews,services');assert.equal(baseline.profile.photographer_id,pp);});
 await check('public profile exact field allowlist',async()=>keys(baseline.profile,'photographer_id,business_name,description,email,phone'));
 await check('public settings exact field allowlist',async()=>{keys(baseline.settings,'primary_colour,secondary_colour,heading_font,body_font,navigation_font,hero_title,hero_description,hero_image_url,show_about,show_services,show_portfolio,show_reviews,show_contact');assert.equal(baseline.settings.hero_title,marker);});
 await check('published about only and exact fields',async()=>{assert.equal(baseline.about.length,1);keys(baseline.about[0],'content_id,title,content,image_url');assert.equal(baseline.about[0].content_id,content_id);});
 await check('published portfolio only and exact fields',async()=>{assert.equal(baseline.portfolio.length,1);keys(baseline.portfolio[0],'portfolio_id,title,description,media_url,thumbnail_url');assert.equal(baseline.portfolio[0].portfolio_id,portfolio_id);});
 await check('active services only and exact fields',async()=>{assert.equal(baseline.services.length,1);keys(baseline.services[0],'service_id,name,description,price,duration_minutes,image_url');assert.equal(baseline.services[0].service_id,service_id);assert.equal(Number(baseline.services[0].price),10);});
 await check('empty review collections',async()=>{assert.deepEqual(baseline.reviews,[]);assert.deepEqual(baseline.allReviews,[]);});
 const directory=async token=>{const data=success(await request('/public/photographers',token));assert.equal(data.length,1);keys(data[0],'photographer_id,business_name');assert.equal(data[0].photographer_id,pp);};
 await check('anonymous directory exposes only published photographer',async()=>directory(null));
 const f=fixtures[1],u=users.find(x=>x.id===f[1]);stage='unrelated photographer password sign-in';const normal=await signIn(f,u);
 const token=normal.session.access_token;
 const equalSite=async jwt=>assert.deepEqual(success(await request(site,jwt)),baseline);
 await check('unrelated authenticated direct service query hidden',async()=>rows(await api(token,'services?select=service_id&photographer_id=eq.'+pp),0));
 await check('password visitor receives identical public website',async()=>equalSite(token));
 await check('password visitor receives identical directory',async()=>directory(token));
 for(const type of ['magiclink','recovery']){
  stage=type+' sign-in';const restrictedSession=await restricted(u,type);
  assert.notEqual(restrictedSession.evidence.session_id,normal.evidence.session_id);
  const t=restrictedSession.session.access_token;
  await check(type+' visitor receives identical public website',async()=>equalSite(t));
  await check(type+' visitor receives identical directory',async()=>directory(t));
  stage=type+' refresh';const fresh=ok(await restrictedSession.c.auth.refreshSession(),'Refresh').session;
  assert.equal(claims(fresh,u.id).session_id,restrictedSession.evidence.session_id);
  await check('refreshed '+type+' visitor receives identical public website',async()=>equalSite(fresh.access_token));
  await check('refreshed '+type+' private endpoint denied',async()=>{const r=await request('/auth/me',fresh.access_token);assert.equal(r.status,403);assert.equal(r.body?.error?.code,'APPLICATION_SESSION_REQUIRED');});
  ok(await restrictedSession.c.auth.signOut({scope:'local'}),'Restricted sign-out');
 }
 stage='password refresh';const fresh=ok(await normal.c.auth.refreshSession(),'Refresh password').session;
 assert.equal(claims(fresh,u.id).session_id,normal.evidence.session_id);
 await check('refreshed password visitor receives identical public website',async()=>equalSite(fresh.access_token));
 await check('password session private endpoint allowed',async()=>{const r=await request('/auth/me',fresh.access_token);assert.equal(r.status,200);assert.equal(r.body?.data?.user_id,u.id);});
 await check('password local sign-out',async()=>ok(await normal.c.auth.signOut({scope:'local'}),'Local sign-out'));
 await check('revoked password private endpoint denied',async()=>{const r=await request('/auth/me',fresh.access_token);assert.ok([401,403].includes(r.status));assert.ok(['UNAUTHORIZED','APPLICATION_SESSION_REQUIRED'].includes(r.body?.error?.code));});
 await check('revoked visitor receives identical public website',async()=>equalSite(fresh.access_token));
 await check('revoked visitor receives identical directory',async()=>directory(fresh.access_token));
 await check('invalid JWT public website remains accessible',async()=>equalSite('invalid-token'));
 await check('unknown website returns 404',async()=>error(await request('/public/websites/missing-'+run),404,'WEBSITE_NOT_FOUND'));
 await check('invalid slug returns 400',async()=>error(await request('/public/websites/INVALID_SLUG'),400,'INVALID_SLUG'));
 stage='unpublish disposable website';ok(await admin.from('photographer_profiles').update({published:false}).eq('photographer_id',pp),'Unpublish');
 await check('unpublished website returns 404',async()=>error(await request(site),404,'WEBSITE_NOT_FOUND'));
 await check('unpublished website with bearer returns 404',async()=>error(await request(site,fresh.access_token),404,'WEBSITE_NOT_FOUND'));
 await check('unpublished directory empty',async()=>assert.deepEqual(success(await request('/public/photographers')),[]));
}catch(error){failed=true;console.error('FAIL: '+stage+'; '+(error instanceof assert.AssertionError?'assertion failed':'operation failed')+'; cleanup follows.');}
finally{
 for(const item of cleanup.reverse()){
  try{ok(await admin.from(item.table).delete().eq(item.key,item.id),'Cleanup');assert.equal(ok(await admin.from(item.table).select(item.key).eq(item.key,item.id),'Verify cleanup').length,0);}
  catch{failed=true;console.error('CLEANUP REQUIRED: '+item.table+' '+item.id);}
 }
 for(const c of clients){try{const r=await c.auth.signOut({scope:'local'});if(r.error&&r.error.code!=='session_not_found'&&r.error.name!=='AuthSessionMissingError')throw new Error();}catch{failed=true;console.error('CLEANUP: local session sign-out failed');}}
 for(const u of disposableUsers.reverse()){
  try{const current=ok(await admin.auth.admin.getUserById(u.id),'Verify identity').user;assert.equal(current.email,u.email);assert.equal(current.app_metadata?.lensflow_public_http_probe,run);ok(await admin.auth.admin.deleteUser(u.id),'Delete identity');}
  catch{failed=true;console.error('CLEANUP REQUIRED: Auth identity '+u.id);}
 }
 try{await inventory();if(before)assert.deepEqual(await snapshot(),before);console.log('CLEANED: original fixture inventory and website rows preserved.');}
 catch{failed=true;console.error('CLEANUP: original fixture verification failed');}
}
console.log('Checks passed: '+passed);
if(failed)process.exitCode=1;
