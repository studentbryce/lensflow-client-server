/**
 * EF.07.6g.7f.4 — genuine anonymous Data API read authorization.
 * No sign-in, privileged keys, publication writes or Express dependency.
 * Run with the original V2 seed; publication mode is an expectation, not an action.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, after, describe, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';

const URL = 'https://dlkgkjhshybzhydfarhg.supabase.co';
const key = process.env.SUPABASE_PUBLISHABLE_KEY;
const mode = process.env.LENSFLOW_PUBLIC_MODE ?? 'unpublished';
assert.equal(process.env.SUPABASE_URL, URL, 'Only LensFlow_V2 is permitted');
assert.ok(typeof key === 'string' && /^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && key.trim() === key,
  'A modern V2 publishable key is required');
assert.ok(!process.env.SUPABASE_SECRET_KEY && !process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Privileged credentials are forbidden');
assert.ok(['unpublished', 'studio-a', 'studio-b'].includes(mode), 'Invalid publication expectation');

const studios = [
  { label:'a', photographer:'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc',
    user:'406e9fef-99c7-499f-a31c-a53e05e1865c', client:'e4eedc0c-5a41-4200-bce6-0098d453880b',
    slug:'lensflow-test-studio-a', displayName:'Sam W.' },
  { label:'b', photographer:'14d412f6-f636-4d99-890b-17c039a2fde6',
    user:'0d062ade-8b4e-47c0-b388-cf5bed73da68', client:'c7d21015-fe9b-49dc-89ed-43a735bfe177',
    slug:'lensflow-test-studio-b', displayName:'Jordan P.' },
];
const published = studios.filter(s => mode === 'studio-' + s.label);
const missing = '00000000-0000-4000-8000-000000000000';
const db = createClient(URL,key,{
  auth:{ persistSession:false, autoRefreshToken:false, detectSessionInUrl:false },
});
function seedId(s,table,n) {
  const h=createHash('md5').update('lensflow-v2-seed-v1:'+s.label+':'+table+':'+n).digest('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
const ids=(s,t,n)=>Array.from({length:n},(_,i)=>seedId(s,t,i+1));
const privateTables=[
  'profiles','clients','bookings','availability_rules','availability_exceptions','invoices',
  'invoice_items','payments','galleries','media','media_favourites','conversations','messages',
  'notifications','photographer_payment_settings','photographer_stripe_accounts','calendar_integrations',
];
const publicTables=[
  ['photographer_profiles','photographer_id',s=>[s.photographer]],
  ['services','service_id',s=>ids(s,'services',3)],
  ['website_settings','website_id',s=>ids(s,'website_settings',1)],
  ['website_content','content_id',s=>ids(s,'website_content',1)],
  ['reviews','review_id',s=>ids(s,'reviews',1)],
  ['portfolio_items','portfolio_id',()=>[]],
  ['website_featured_reviews','review_id',()=>[]],
];
function rows(result,label) {
  assert.ok(!result.error,label+' query failed (code: '+(result.error?.code||'unknown')+')');
  assert.equal(result.status,200,label+' expected HTTP 200');
  assert.ok(Array.isArray(result.data),label+' expected row array');
  return result.data;
}
function exact(data,field,expected,label) {
  assert.ok(JSON.stringify(data.map(r=>r[field]).sort())===JSON.stringify([...expected].sort()),
    label+' expected '+expected.length+' exact fixture IDs, got '+data.length);
}
function denied(result,label) {
  // 42501 is PostgreSQL insufficient_privilege; an invalid key or network error is not a pass.
  assert.ok(result.error?.code==='42501' && [401,403].includes(result.status) && result.data===null,
    label+' expected insufficient_privilege (42501), got status '+result.status+' / '+(result.error?.code||'none'));
}
async function assertNoSession() {
  const {data,error}=await db.auth.getSession();
  assert.ok(!error && data.session===null,'Anonymous client must have no session');
}
async function assertPublication() {
  const result=await db.from('photographer_profiles').select('photographer_id,published,slug',{count:'exact'});
  const data=rows(result,'Publication preflight');
  exact(data,'photographer_id',published.map(s=>s.photographer),'Publication expectation');
  assert.equal(result.count,published.length,'Publication count');
  assert.ok(data.every(r=>r.published===true && published.some(s=>s.photographer===r.photographer_id && s.slug===r.slug)),
    'Publication metadata mismatch');
}
before(async()=>{
  await assertNoSession();
  await assertPublication();
},{timeout:60000});
after(async()=>{
  await assertNoSession();
  await assertPublication();
},{timeout:60000});

describe('Anonymous private table restrictions',()=>{
  for(const table of privateTables) {
    test(table+': SELECT denied',{timeout:30000},async()=>{
      denied(await db.from(table).select('*').limit(1),table);
    });
  }
});
describe('Anonymous public table visibility ('+mode+')',()=>{
  for(const [table,field,expected] of publicTables) {
    test(table+': exact unfiltered visible fixture IDs',{timeout:30000},async()=>{
      const result=await db.from(table).select(field,{count:'exact'});
      const allowed=published.flatMap(expected);
      exact(rows(result,table),field,allowed,table);
      assert.equal(result.count,allowed.length,table+' visible count');
    });
    for(const s of studios) {
      test(table+': studio '+s.label.toUpperCase()+' scoped listing',{timeout:30000},async()=>{
        const allowed=published.includes(s)?expected(s):[];
        const result=await db.from(table).select(field,{count:'exact'}).eq('photographer_id',s.photographer);
        exact(rows(result,table),field,allowed,table);
        assert.equal(result.count,allowed.length,table+' scoped count');
      });
    }
  }
  for(const s of studios) {
    test('studio '+s.label.toUpperCase()+': direct slug lookup',{timeout:30000},async()=>{
      const result=await db.from('photographer_profiles').select('photographer_id,slug,published').eq('slug',s.slug);
      const data=rows(result,'slug lookup');
      exact(data,'photographer_id',published.includes(s)?[s.photographer]:[],'slug lookup');
      assert.ok(data.every(r=>r.slug===s.slug && r.published===true),'Unexpected slug metadata');
    });
  }
  test('unknown valid photographer ID hidden',{timeout:30000},async()=>{
    exact(rows(await db.from('photographer_profiles').select('photographer_id').eq('photographer_id',missing),'unknown photographer'),
      'photographer_id',[],'unknown photographer');
  });
});
describe('Anonymous public review RPC restrictions',()=>{
  const fields=['comment','created_at','display_name','photographer_id','rating','review_id'].sort();
  for(const s of studios) {
    test('studio '+s.label.toUpperCase()+': public reviews and exact response fields',{timeout:30000},async()=>{
      const result=await db.rpc('get_public_reviews',{p_photographer_id:s.photographer});
      const data=rows(result,'public reviews');
      exact(data,'review_id',published.includes(s)?ids(s,'reviews',1):[],'public reviews');
      for(const r of data) {
        assert.ok(JSON.stringify(Object.keys(r).sort())===JSON.stringify(fields),'Unexpected public review fields');
        assert.ok(r.photographer_id===s.photographer && r.display_name===s.displayName && r.rating===5,
          'Review identity or display metadata mismatch');
      }
    });
    test('studio '+s.label.toUpperCase()+': featured reviews empty in original seed',{timeout:30000},async()=>{
      exact(rows(await db.rpc('get_featured_reviews',{p_photographer_id:s.photographer}),'featured reviews'),
        'review_id',[],'featured reviews');
    });
  }
  for(const name of ['get_public_reviews','get_featured_reviews']) {
    test(name+': unknown photographer returns no records',{timeout:30000},async()=>{
      exact(rows(await db.rpc(name,{p_photographer_id:missing}),name),'review_id',[],name);
    });
  }
});

// Diagnostics intentionally excluded from the passing security-control count.
// Run only for a published synthetic studio. Report booleans, never actual identifiers.
// A query failure is not silently interpreted as a resolved weakness.
after(async()=>{
  if(!published.length) return;
  const s=published[0];
  const profile=await db.from('photographer_profiles').select('user_id').eq('photographer_id',s.photographer);
  const review=await db.from('reviews').select('client_id,booking_id').eq('review_id',seedId(s,'reviews',1));
  const outcome=(result,check,label)=>{
    if(result.error?.code==='42501' && [401,403].includes(result.status) && result.data===null) return 'column access denied; review remediation';
    const data=rows(result,label);
    assert.equal(data.length,1,label+' expected exactly one published fixture');
    return check(data[0])?'EXPOSURE REPRODUCED':'not reproduced; review remediation';
  };
  const profileFinding=outcome(profile,r=>r.user_id===s.user,'RLS-05');
  const reviewFinding=outcome(review,r=>r.client_id===s.client && r.booking_id===seedId(s,'bookings',3),'RLS-06');
  process.stdout.write('DIAGNOSTIC RLS-05: '+profileFinding+'\n');
  process.stdout.write('DIAGNOSTIC RLS-06: '+reviewFinding+'\n');
},{timeout:60000});
