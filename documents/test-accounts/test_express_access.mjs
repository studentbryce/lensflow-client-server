/**
 * EF.07.6g.7d - live Express HTTP authentication and read authorization.
 * Run against a locally started V2 Express server, never a deployed API.
 * node --env-file=.env.rls-tests.local --test documents/test-accounts/test_express_access.mjs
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
const missing = '00000000-0000-4000-8000-000000000000';
const sessions = new Map();
async function request(path, authorization) {
  assert.ok(path.startsWith('/') && !path.startsWith('//'),'Invalid local API path');
  const headers = { Accept:'application/json' };
  if (authorization !== undefined) headers.Authorization = authorization;
  let res;
  try {
    res = await fetch(API+path,{ method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(20000) });
  } catch {
    assert.fail('Local API transport failed: '+path+' (verify V2 Express is running)');
  }
  assert.ok(res.headers.get('content-type')?.includes('application/json'),'Expected JSON from '+path);
  let body;
  try { body=await res.json(); } catch { assert.fail('Invalid JSON from '+path); }
  return {status:res.status,body};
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
function idIs(row,field,id,label) {
  assert.ok(row?.[field]===id,label+' fixture identity mismatch');
}
function noForeign(data,other,label) {
  const serialized=JSON.stringify(data);
  const forbidden=[other.photographer,other.client,other.photographerUser,other.clientUser,
    ...ids(other,'bookings',4),...ids(other,'invoices',4),...ids(other,'invoice_items',4),
    ...ids(other,'services',3),...ids(other,'galleries',3),...ids(other,'availability_rules',5),
    ...ids(other,'availability_exceptions',1),...ids(other,'conversations',1),...ids(other,'messages',4)];
  assert.ok(forbidden.every(id=>!serialized.includes(id)),label+' contains unrelated fixture identifier');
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
    sessions.get(a.label).booking=booking.data;
  }
},{timeout:90000});
after(async()=>{
  const failed=[];
  for(const [label,{db}] of sessions) {
    try { const {error}=await db.auth.signOut({scope:'local'}); if(error) failed.push(label); }
    catch { failed.push(label); }
  }
  assert.equal(failed.length,0,'Test session cleanup failed');
},{timeout:30000});

const protectedRoutes=[
  '/auth/me','/auth/profile','/bookings','/bookings/'+seedId(studios[0],'bookings',1),
  '/bookings/availability/busy?photographer_id='+studios[0].photographer+'&date=2026-12-07',
  '/photographer/clients','/photographer/services','/photographer/invoices','/photographer/galleries',
  '/photographer/settings','/client/profile','/client/bookings','/client/invoices','/client/galleries',
  '/dashboard?today=2026-12-03','/calendar?start=2026-12-01&end=2026-12-31',
  '/client/dashboard?today=2026-12-03','/photographer/messages','/photographer/reviews',
  '/client/messages','/client/reviews','/photographer/website','/messages/unread-count',
];
describe('HTTP authentication',()=>{
  test('public health endpoint remains accessible',async()=>{
    const r=await request('/health'); assert.ok(r.status===200 && r.body.success===true);
  });
  for(const path of protectedRoutes) {
    for(const [label,header] of [['missing token',undefined],['wrong scheme','Basic invalid'],['invalid token','Bearer invalid-token'],['publishable key is not a user JWT','Bearer '+key]]) {
      test(path+': '+label,{timeout:30000},async()=>denied(await request(path,header),401,'UNAUTHORIZED',path));
    }
  }
  test('tampered genuine JWT rejected',{timeout:30000},async()=>{
    const token=sessions.get(actors[0].label).token;
    const parts=token.split('.');
    assert.equal(parts.length,3,'Expected JWT');
    parts[2]=(parts[2][0]==='A'?'B':'A')+parts[2].slice(1);
    denied(await request('/auth/me','Bearer '+parts.join('.')),401,'UNAUTHORIZED','tampered JWT');
  });
});
const photographerLists=[
  ['/photographer/clients','client_id',s=>[s.client],d=>d,d=>d.client,'CLIENT_NOT_FOUND'],
  ['/photographer/services','service_id',s=>ids(s,'services',3),d=>d,d=>d,'SERVICE_NOT_FOUND'],
  ['/photographer/invoices','invoice_id',s=>ids(s,'invoices',4),d=>d,d=>d.invoice,'INVOICE_NOT_FOUND'],
  ['/photographer/galleries','gallery_id',s=>ids(s,'galleries',3),d=>d.galleries,d=>d.gallery,'GALLERY_NOT_FOUND'],
];
const clientLists=[
  ['/client/bookings','booking_id',s=>ids(s,'bookings',4),d=>d,d=>d,'BOOKING_NOT_FOUND'],
  ['/client/invoices','invoice_id',s=>ids(s,'invoices',4).slice(1),d=>d.invoices,d=>d.invoice,'INVOICE_NOT_FOUND'],
  ['/client/galleries','gallery_id',s=>[seedId(s,'galleries',3)],d=>d.galleries,d=>d.gallery,'GALLERY_NOT_FOUND'],
];
for(const a of actors) {
  const s=a.studio, other=studios.find(x=>x!==s), photo=a.role==='photographer';
  const ownBooking=seedId(s,'bookings',1), foreignBooking=seedId(other,'bookings',1);
  const call=path=>request(path,bearer(a));
  describe(a.label+' HTTP authorization',()=>{
    test('verified identity ignores spoofed query identity',async()=>{
      const d=ok(await call('/auth/me?user_id='+other[a.role+'User']+'&role='+ (photo?'client':'photographer')),'me');
      idIs(d,'user_id',a.user,'me'); assert.ok(d.email===a.email,'Auth email mismatch');
    });
    test('application profile role and identity',async()=>{
      const d=ok(await call('/auth/profile'),'profile'); idIs(d,'user_id',a.user,'profile'); assert.ok(d.role===a.role,'Role mismatch');
    });
    test('shared bookings list returns exact own records',async()=>{
      const d=ok(await call('/bookings?photographer_id='+other.photographer),'bookings'); exact(d,'booking_id',ids(s,'bookings',4),'bookings'); noForeign(d,other,'bookings');
    });
    test('shared booking detail own permitted',async()=>{const d=ok(await call('/bookings/'+ownBooking),'booking');idIs(d,'booking_id',ownBooking,'booking');noForeign(d,other,'booking');});
    test('shared foreign booking hidden',async()=>denied(await call('/bookings/'+foreignBooking),404,'BOOKING_NOT_FOUND','foreign booking'));
    test('missing booking indistinguishable from foreign booking',async()=>{
      const foreign=await call('/bookings/'+foreignBooking), absent=await call('/bookings/'+missing);
      denied(absent,404,'BOOKING_NOT_FOUND','missing booking'); denied(foreign,404,'BOOKING_NOT_FOUND','foreign booking');
      assert.ok(JSON.stringify(absent.body)===JSON.stringify(foreign.body),'Existence disclosure');
    });
    test('busy times associated schedule permitted',async()=>{
      const b=sessions.get(a.label).booking;
      const d=ok(await call('/bookings/availability/busy?photographer_id='+s.photographer+'&date='+b.booking_date),'busy');
      assert.ok(Array.isArray(d)&&d.some(x=>x.start_time===b.start_time&&x.end_time===b.end_time),'Own interval missing');
      assert.ok(d.every(x=>Object.keys(x).sort().join(',')==='end_time,start_time'),'Busy times reveal extra fields');
    });
    test('busy times unrelated schedule forbidden',async()=>{
      const b=sessions.get(a.label).booking;
      denied(await call('/bookings/availability/busy?photographer_id='+other.photographer+'&date='+b.booking_date),403,'AVAILABILITY_FORBIDDEN','foreign schedule');
    });
    for(const [path,field,expected,list,detail,code] of photo?photographerLists:clientLists) {
      test(path+': list exact owned IDs',async()=>{
        const d=ok(await call(path+'?photographer_id='+other.photographer+'&client_id='+other.client),path);
        exact(list(d),field,expected(s),path); noForeign(d,other,path);
      });
      test(path+': own detail permitted',async()=>{
        const id=expected(s)[0],d=ok(await call(path+'/'+id),path);idIs(detail(d),field,id,path);noForeign(d,other,path);
      });
      test(path+': foreign detail denied',async()=>denied(await call(path+'/'+expected(other)[0]),404,code,path));
      test(path+': missing and foreign indistinguishable',async()=>{
        const x=await call(path+'/'+missing),y=await call(path+'/'+expected(other)[0]);
        denied(x,404,code,path);denied(y,404,code,path);
        assert.ok(JSON.stringify(x.body)===JSON.stringify(y.body),path+' existence disclosure');
      });
    }
    for(const [path] of photo?clientLists:photographerLists) {
      test(path+': wrong role denied',async()=>denied(await call(path),403,photo?'CLIENT_REQUIRED':'PHOTOGRAPHER_REQUIRED',path));
    }
    test('opposite role profile/settings denied',async()=>{
      const path=photo?'/client/profile':'/photographer/settings';
      denied(await call(path),403,photo?'CLIENT_REQUIRED':'PHOTOGRAPHER_REQUIRED',path);
    });
    test('own profile/settings permitted',async()=>{
      const d=ok(await call(photo?'/photographer/settings':'/client/profile'),'account');
      idIs(photo?d.profile:d,'user_id',a.user,'account');
      if(photo) idIs(d.business,'photographer_id',s.photographer,'business');
      noForeign(d,other,'account');
    });
    test('booking management related data respects role',async()=>{
      const r=await call('/bookings/'+ownBooking+'/related');
      if(!photo) denied(r,403,'PHOTOGRAPHER_REQUIRED','booking management');
      else {const d=ok(r,'booking management');idIs(d.invoice,'invoice_id',seedId(s,'invoices',1),'related invoice');idIs(d.gallery,'gallery_id',seedId(s,'galleries',1),'related gallery');noForeign(d,other,'related');}
    });
    if(!photo) {
      test('draft invoice hidden by Express despite current direct RLS visibility',async()=>denied(await call('/client/invoices/'+seedId(s,'invoices',1)),404,'INVOICE_NOT_FOUND','draft invoice'));
      for(const [n,label] of [[1,'unpublished'],[2,'unpaid']]) {
        test(label+' gallery detail denied',async()=>denied(await call('/client/galleries/'+seedId(s,'galleries',n)),404,'GALLERY_NOT_FOUND',label));
      }
    }
  });
}
