/**
 * EF.07.6g.7e.6 - genuine-session Express negative PATCH tests.
 * Explicit opt-in: LENSFLOW_ENABLE_NEGATIVE_WRITES=1
 * Run only against original isolated V2 synthetic fixtures.
 * HTTP requests are not rollback-only. Stop on any unexpected outcome.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, after, describe, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';

const URL = 'https://dlkgkjhshybzhydfarhg.supabase.co';
const API = 'http://127.0.0.1:3001/api';
const key = process.env.SUPABASE_PUBLISHABLE_KEY;
const password = process.env.TEST_ACCOUNT_PASSWORD;
assert.ok(process.env.SUPABASE_URL === URL,'Only LensFlow_V2 is permitted');
assert.ok(typeof key === 'string' && /^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && key.trim() === key,'V2 publishable key required');
assert.ok(typeof password === 'string' && password.length >= 12,'Test password required');
assert.ok(!process.env.SUPABASE_SECRET_KEY && !process.env.SUPABASE_SERVICE_ROLE_KEY,'Privileged keys forbidden');

const studios = [
  { label:'A', index:1, photographer:'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc', client:'e4eedc0c-5a41-4200-bce6-0098d453880b',
    photographerUser:'406e9fef-99c7-499f-a31c-a53e05e1865c', clientUser:'2cb4fcb6-92e6-4ef9-be2f-29556bf70808' },
  { label:'B', index:2, photographer:'14d412f6-f636-4d99-890b-17c039a2fde6', client:'c7d21015-fe9b-49dc-89ed-43a735bfe177',
    photographerUser:'0d062ade-8b4e-47c0-b388-cf5bed73da68', clientUser:'372518b6-6e4b-4444-8ef4-7795edc00fbc' },
];
const actors = studios.flatMap(studio => ['photographer','client'].map(role => ({
  studio,role,label:role+' '+studio.label,user:studio[role+'User'],
  email:'lensflow.'+role+studio.index+(role==='photographer'?'@lensflow.com':'@example.com'),
})));
function seedId(s,table,n) {
  const h = createHash('md5').update('lensflow-v2-seed-v1:'+s.label.toLowerCase()+':'+table+':'+n).digest('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
const ids = (s,t,n) => Array.from({length:n},(_,i)=>seedId(s,t,i+1));
assert.ok(process.env.LENSFLOW_ENABLE_NEGATIVE_WRITES==='1','Explicit opt-in required: LENSFLOW_ENABLE_NEGATIVE_WRITES=1');
const sessions = new Map();
async function request(path, authorization, body) {
  assert.ok(path.startsWith('/') && !path.startsWith('//'),'Invalid local API path');
  const headers = { Accept:'application/json' };
  if (authorization !== undefined) headers.Authorization = authorization;
  if (body !== undefined) headers['Content-Type']='application/json';
  let res;
  try {
    res = await fetch(API+path,{ method:body===undefined?'GET':'PATCH',headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000) });
  } catch {
    assert.fail('Local API transport failed: '+path+' (verify V2 Express is running)');
  }
  assert.ok(res.headers.get('content-type')?.includes('application/json'),'Expected JSON from '+path);
  let responseBody;
  try { responseBody=await res.json(); } catch { assert.fail('Invalid JSON from '+path); }
  return {status:res.status,body:responseBody};
}
function bearer(actor) { return 'Bearer '+sessions.get(actor.label).token; }
function ok(result,label) {
  assert.equal(result.status,200,label+' HTTP status');
  assert.ok(result.body?.success===true && result.body.data!==undefined,label+' success envelope');
  return result.body.data;
}
function denied(result,status,code,label) {
  assert.equal(result.status,status,label+' HTTP status');
  assert.ok(result.body?.success===false && result.body.error?.code===code &&
    !Object.hasOwn(result.body,'data'),label+' safe error envelope');
}
function exact(rows,field,expected,label) {
  assert.ok(Array.isArray(rows),label+' row array required');
  assert.ok(JSON.stringify(rows.map(r=>r[field]).sort())===JSON.stringify([...expected].sort()),label+' exact fixture IDs differ');
}
before(async()=>{
  const health=await request('/health');
  assert.ok(health.status===200 && health.body?.success===true && health.body.message==='LensFlow API is running','Expected local LensFlow API');
  for (const a of actors) {
    const db=createClient(URL,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
    const {data,error}=await db.auth.signInWithPassword({email:a.email,password});
    if (!error && data.session) sessions.set(a.label,{db,token:data.session.access_token});
    assert.ok(!error && data.session && data.user?.id===a.user,a.label+' sign-in failed');
    const verified=await db.auth.getUser();
    assert.ok(!verified.error && verified.data.user?.id===a.user &&
      verified.data.user.app_metadata?.lensflow_test_fixture===true,a.label+' fixture verification failed');
    const profile=await db.from('profiles').select('user_id,role').eq('user_id',a.user).single();
    assert.ok(!profile.error && profile.data?.role===a.role,a.label+' application role mismatch');
    const business=await db.from('photographer_profiles').select('photographer_id,published')
      .eq('photographer_id',a.studio.photographer).single();
    assert.ok(!business.error && business.data?.published===false,a.label+' unpublished studio preflight failed');
    const relationship=await db.from('clients').select('client_id,user_id,photographer_id')
      .eq('client_id',a.studio.client).single();
    assert.ok(!relationship.error && relationship.data?.user_id===a.studio.clientUser &&
      relationship.data?.photographer_id===a.studio.photographer,a.label+' client association mismatch');
    const booking=await db.from('bookings').select('booking_date,start_time,end_time,status')
      .eq('booking_id',seedId(a.studio,'bookings',1)).single();
    assert.ok(!booking.error && booking.data?.status==='pending',a.label+' pending booking fixture missing');
    const identity=ok(await request('/auth/me',bearer(a)),'Express identity preflight');
    assert.ok(identity.user_id===a.user && identity.email===a.email,'Local Express fixture identity mismatch');
  }
  baseline=await snapshotAll();
},{timeout:120000});
after(async()=>{
  let integrityError;
  if (baseline) {
    try { assertSame(await snapshotAll(),baseline,'Final complete fixture snapshot'); }
    catch (error) { integrityError=error; }
  }
  const failed=[];
  for(const [label,{db}] of sessions) {
    try { const {error}=await db.auth.signOut({scope:'local'}); if(error) failed.push(label); }
    catch { failed.push(label); }
  }
  if (integrityError) throw integrityError;
  assert.equal(failed.length,0,'Test session cleanup failed');
},{timeout:120000});


const tables=[
  ['profiles','user_id',s=>[s.photographerUser,s.clientUser]],
  ['photographer_profiles','photographer_id',s=>[s.photographer]],
  ['clients','client_id',s=>[s.client]],
  ['services','service_id',s=>ids(s,'services',3)],
  ['availability_rules','availability_rule_id',s=>ids(s,'availability_rules',5)],
  ['availability_exceptions','exception_id',s=>ids(s,'availability_exceptions',1)],
  ['bookings','booking_id',s=>ids(s,'bookings',4)],
  ['invoices','invoice_id',s=>ids(s,'invoices',4)],
  ['invoice_items','invoice_item_id',s=>ids(s,'invoice_items',4)],
  ['payments','payment_id',s=>ids(s,'payments',1)],
  ['galleries','gallery_id',s=>ids(s,'galleries',3)],
  ['conversations','conversation_id',s=>ids(s,'conversations',1)],
  ['messages','message_id',s=>ids(s,'messages',4)],
  ['reviews','review_id',s=>ids(s,'reviews',1)],
  ['website_settings','website_id',s=>ids(s,'website_settings',1)],
  ['website_content','content_id',s=>ids(s,'website_content',1)],
  ['photographer_payment_settings','photographer_id',s=>[s.photographer]],
  ['photographer_stripe_accounts','photographer_id',()=>[]],
];
let baseline;
let halted=false;
const marker='Synthetic negative authorization probe';
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value!==null && typeof value==='object') return Object.fromEntries(
    Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
async function snapshot(studio,table) {
  const [,field,expected]=tables.find(t=>t[0]===table);
  const db=sessions.get('photographer '+studio.label).db;
  const result=await db.from(table).select('*',{count:'exact'}).order(field);
  assert.ok(!result.error && Array.isArray(result.data),studio.label+' '+table+' snapshot failed');
  assert.equal(result.count,expected(studio).length,studio.label+' '+table+' fixture count');
  exact(result.data,field,expected(studio),studio.label+' '+table);
  if(table==='bookings'||table==='invoices') {
    const states=table==='bookings'?['pending','confirmed','completed','cancelled']:['draft','sent','paid','overdue'];
    assert.ok(states.every((status,i)=>result.data.find(r=>r[field]===seedId(studio,table,i+1))?.status===status),
      studio.label+' '+table+' fixture states changed');
  }
  if(table==='photographer_profiles') assert.ok(result.data[0].published===false,'Studio must stay unpublished');
  return createHash('sha256').update(JSON.stringify(canonical(result.data))).digest('hex');
}
async function snapshotAll() {
  const entries=[];
  for(const s of studios) for(const [table] of tables) entries.push([s.label+':'+table,await snapshot(s,table)]);
  return Object.fromEntries(entries);
}
function assertSame(actual,expected,label) {
  assert.ok(Object.keys(expected).every(k=>actual[k]===expected[k]),label+' changed; STOP and inspect fixtures before rerun');
}
async function probe({path,authorization,body,status,code,targets}) {
  assert.ok(!halted,'Stopped after an earlier unexpected result; inspect fixtures before rerun');
  assert.ok(baseline,'Complete fixture preflight required');
  // Snapshot both studios' affected tables, including potential indirect writes.
  const readTargets=async()=>{
    const out={};
    for(const s of studios) for(const table of targets) out[s.label+':'+table]=await snapshot(s,table);
    return out;
  };
  try {
    const previous=await readTargets();
    assertSame(previous,Object.fromEntries(Object.keys(previous).map(k=>[k,baseline[k]])),'Pre-request snapshot');
    let result, requestError;
    try { result=await request(path,authorization,body); } catch(error) { requestError=error; }
    // Even transport failure or an unexpected HTTP result must be followed by a read.
    assertSame(await readTargets(),previous,'Post-request snapshot');
    if(requestError) throw requestError;
    denied(result,status,code,path);
  } catch(error) {
    halted=true;
    throw error;
  }
}

describe('Negative PATCH authentication',()=>{
  const path='/bookings/'+seedId(studios[0],'bookings',1)+'/status';
  for(const [label,authorization] of [['missing token',undefined],['invalid token','Bearer invalid-token']]) {
    test(label,{timeout:60000},()=>probe({path,authorization,body:{status:'confirmed'},status:401,code:'UNAUTHORIZED',targets:['bookings']}));
  }
  for(const [label,authorization] of [['wrong scheme','Basic invalid'],['publishable key','Bearer '+key]]) {
    test(label,{timeout:60000},()=>probe({path,authorization,body:{status:'confirmed'},status:401,code:'UNAUTHORIZED',targets:['bookings']}));
  }
});

for(const actor of actors) {
  const s=actor.studio,other=studios.find(x=>x!==s);
  const own=(table,n=1)=>seedId(s,table,n);
  const foreign=(table,n=1)=>seedId(other,table,n);
  const profile={first_name:marker,last_name:'Fixture',phone:null};
  const photo=actor.role==='photographer';
  const cases=photo?[
    ['account role injection','/photographer/settings/account',{...profile,role:'client'},400,'INVALID_FIELDS',['profiles']],
    ['account owner injection','/photographer/settings/account',{...profile,user_id:other.photographerUser},400,'INVALID_FIELDS',['profiles']],
    ['account unconfirmed email','/photographer/settings/account',{...profile,email:'lensflow.unconfirmed@example.com'},400,'EMAIL_NOT_CONFIRMED',['profiles']],
    ['business owner injection','/photographer/settings/business',{business_name:marker,email:actor.email,photographer_id:other.photographer},400,'INVALID_FIELDS',['photographer_profiles']],
    ['client role injection','/photographer/clients/'+s.client,{role:'photographer'},400,'INVALID_FIELDS',['profiles','clients']],
    ['client association injection','/photographer/clients/'+s.client,{photographer_id:other.photographer},400,'INVALID_FIELDS',['profiles','clients']],
    ['service owner injection','/photographer/services/'+own('services'),{name:marker,photographer_id:other.photographer},400,'INVALID_FIELDS',['services']],
    ['gallery client reassignment','/photographer/galleries/'+own('galleries'),{client_id:other.client},400,'IMMUTABLE_RELATION',['galleries']],
    ['gallery booking reassignment','/photographer/galleries/'+own('galleries'),{booking_id:foreign('bookings')},400,'IMMUTABLE_RELATION',['galleries']],
    ['invoice owner injection','/photographer/invoices/'+own('invoices'),{photographer_id:other.photographer},400,'INVALID_FIELDS',['invoices','invoice_items','payments']],
    ['foreign client notes','/photographer/clients/'+other.client,{notes:marker},404,'CLIENT_NOT_FOUND',['profiles','clients']],
    ['foreign service name','/photographer/services/'+foreign('services'),{name:marker},404,'SERVICE_NOT_FOUND',['services']],
    ['foreign gallery name','/photographer/galleries/'+foreign('galleries'),{name:marker},404,'GALLERY_NOT_FOUND',['galleries']],
    ['foreign draft invoice status','/photographer/invoices/'+foreign('invoices')+'/status',{status:'sent'},404,'INVOICE_NOT_FOUND',['invoices','payments']],
    ['foreign booking status','/bookings/'+foreign('bookings')+'/status',{status:'confirmed'},404,'BOOKING_NOT_FOUND',['bookings']],
    ['paid invoice cannot become sent','/photographer/invoices/'+own('invoices',3)+'/status',{status:'sent'},409,'INVALID_TRANSITION',['invoices','payments']],
    ['linked confirmed booking cannot be cancelled','/bookings/'+own('bookings',2)+'/status',{status:'cancelled'},409,'BOOKING_HAS_DEPENDENCIES',['bookings','invoices','galleries']],
    ['photographer cannot use client profile write','/client/profile',profile,403,'CLIENT_REQUIRED',['profiles']],
  ]:[
    ['profile role injection','/client/profile',{...profile,role:'photographer'},400,'INVALID_PROFILE',['profiles']],
    ['profile owner injection','/client/profile',{...profile,user_id:other.clientUser},400,'INVALID_PROFILE',['profiles']],
    ['profile photographer injection','/client/profile',{...profile,photographer_id:other.photographer},400,'INVALID_PROFILE',['profiles','clients']],
    ['own booking cannot be confirmed by client','/bookings/'+own('bookings')+'/status',{status:'confirmed'},403,'PHOTOGRAPHER_REQUIRED',['bookings']],
    ['foreign booking status','/bookings/'+foreign('bookings')+'/status',{status:'confirmed'},404,'BOOKING_NOT_FOUND',['bookings']],
    ['associated service cannot be edited','/photographer/services/'+own('services'),{name:marker},403,'PHOTOGRAPHER_REQUIRED',['services']],
    ['client cannot use photographer client edit','/photographer/clients/'+s.client,{notes:marker},403,'PHOTOGRAPHER_REQUIRED',['profiles','clients']],
    ['client cannot edit paid gallery','/photographer/galleries/'+own('galleries',3),{name:marker},403,'PHOTOGRAPHER_REQUIRED',['galleries']],
    ['client cannot mark invoice paid','/photographer/invoices/'+own('invoices',2)+'/status',{status:'paid'},403,'PHOTOGRAPHER_REQUIRED',['invoices','payments']],
    ['client cannot change photographer settings','/photographer/settings/account',profile,403,'PHOTOGRAPHER_REQUIRED',['profiles']],
  ];
  describe(actor.label+' prohibited PATCH operations',()=>{
    for(const [label,path,body,status,code,targets] of cases) {
      test(label,{timeout:60000},()=>probe({path,authorization:bearer(actor),body,status,code,targets}));
    }
  });
}
