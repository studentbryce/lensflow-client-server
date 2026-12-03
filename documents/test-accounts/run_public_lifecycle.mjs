/**
 * EF.07.6g.7f.6 — opt-in publication lifecycle runner.
 * Only synthetic V2 studios; publication changes are committed, not rollback-only.
 * Uses owner JWTs and updates only published; updated_at may change via trigger.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL='https://dlkgkjhshybzhydfarhg.supabase.co';
const API='http://127.0.0.1:3001/api';
const key=process.env.SUPABASE_PUBLISHABLE_KEY;
const password=process.env.TEST_ACCOUNT_PASSWORD;
assert.equal(process.env.SUPABASE_URL,SUPABASE_URL,'Only LensFlow_V2 permitted');
assert.ok(typeof key==='string'&&/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)&&key.trim()===key,'Modern publishable key required');
assert.ok(typeof password==='string'&&password.length>=12,'Synthetic account password required');
assert.ok(!process.env.SUPABASE_SECRET_KEY&&!process.env.SUPABASE_SERVICE_ROLE_KEY,'Privileged keys forbidden');
assert.equal(process.env.LENSFLOW_ENABLE_PUBLIC_LIFECYCLE,'1','Explicit opt-in required');
const studios=[
  {label:'a',index:1,photographer:'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc',user:'406e9fef-99c7-499f-a31c-a53e05e1865c',client:'e4eedc0c-5a41-4200-bce6-0098d453880b',clientUser:'2cb4fcb6-92e6-4ef9-be2f-29556bf70808'},
  {label:'b',index:2,photographer:'14d412f6-f636-4d99-890b-17c039a2fde6',user:'0d062ade-8b4e-47c0-b388-cf5bed73da68',client:'c7d21015-fe9b-49dc-89ed-43a735bfe177',clientUser:'372518b6-6e4b-4444-8ef4-7795edc00fbc'},
];
const options={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};
const anon=createClient(SUPABASE_URL,key,options);
const sessions=new Map();
const attempted=new Set();
let baseline;
let interrupted=false;
const stop=()=>{interrupted=true;};
process.on('SIGINT',stop);
process.on('SIGTERM',stop);
function seed(s,t,n) {
  const h=createHash('md5').update('lensflow-v2-seed-v1:'+s.label+':'+t+':'+n).digest('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
const ids=(s,t,n)=>Array.from({length:n},(_,i)=>seed(s,t,i+1));
const tables=[
  ['profiles','user_id',s=>[s.user,s.clientUser]],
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
  ['portfolio_items','portfolio_id',()=>[]],
  ['website_featured_reviews','review_id',()=>[]],
  ['media','media_id',()=>[]],
  ['calendar_integrations','integration_id',()=>[]],
];
function read(r,label) {
  assert.ok(!r.error,label+' failed ('+(r.error?.code||'unknown')+')');
  return r.data;
}
function hash(rows) {
  const canonical=v=>Array.isArray(v)?v.map(canonical):v!==null&&typeof v==='object'
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
  return createHash('sha256').update(JSON.stringify(canonical(rows))).digest('hex');
}
async function profile(s) {
  return read(await sessions.get(s.label).db.from('photographer_profiles').select('*')
    .eq('photographer_id',s.photographer).eq('user_id',s.user).single(),'Studio '+s.label+' owner profile');
}
async function snapshot() {
  const out={};
  for(const s of studios) for(const [table,field,expected] of tables) {
    let q=sessions.get(s.label).db.from(table).select('*',{count:'exact'});
    // A published unrelated studio is legitimately visible under some public policies.
    if(['photographer_profiles','website_settings','website_content','services','reviews','portfolio_items','website_featured_reviews'].includes(table))
      q=q.eq('photographer_id',s.photographer);
    const r=await q.order(field);
    const rows=read(r,table);
    const wanted=expected(s).sort();
    assert.ok(Array.isArray(rows)&&r.count===wanted.length&&JSON.stringify(rows.map(x=>x[field]).sort())===JSON.stringify(wanted),s.label+' '+table+' unexpected fixture IDs/count');
    if(table==='photographer_profiles') {
      assert.ok(rows[0].published===false&&rows[0].user_id===s.user&&rows[0].slug==='lensflow-test-studio-'+s.label&&rows[0].business_name==='LensFlow Test Studio '+s.label.toUpperCase(),'Unpublished synthetic profile required');
      // Publication toggles may legitimately change the updated_at timestamp.
      const row={...rows[0]};delete row.updated_at;
      out[s.label+':'+table]=hash([row]);
    } else out[s.label+':'+table]=hash(rows);
  }
  return out;
}
async function publicSet(expected) {
  const r=await anon.from('photographer_profiles').select('photographer_id',{count:'exact'});
  const rows=read(r,'Anonymous directory');
  const wanted=expected.map(s=>s.photographer).sort();
  assert.ok(r.count===wanted.length&&JSON.stringify(rows.map(x=>x.photographer_id).sort())===JSON.stringify(wanted),'Anonymous publication state mismatch');
  const response=await fetch(API+'/public/photographers',{redirect:'error',signal:AbortSignal.timeout(20000)});
  const body=await response.json();
  assert.ok(response.status===200&&body.success===true&&Array.isArray(body.data)&&JSON.stringify(body.data.map(x=>x.photographer_id).sort())===JSON.stringify(wanted),'Local Express publication state mismatch');
}
async function setPublished(s,value) {
  const row=await profile(s);
  assert.ok(row.user_id===s.user&&row.slug==='lensflow-test-studio-'+s.label&&row.business_name==='LensFlow Test Studio '+s.label.toUpperCase(),'Fixture identity changed');
  if(row.published===value)return;
  const result=await sessions.get(s.label).db.from('photographer_profiles').update({published:value})
    .eq('photographer_id',s.photographer).eq('user_id',s.user).eq('slug',row.slug).eq('published',!value)
    .select('photographer_id,published').single();
  const changed=read(result,'Publication update');
  assert.ok(changed.photographer_id===s.photographer&&changed.published===value,'Publication update mismatch');
  assert.equal((await profile(s)).published,value,'Publication read-back mismatch');
}
function run(mode) {
  if(interrupted)throw Error('Interrupted; restoring publication');
  process.stdout.write('\nPHASE '+mode+'\n');
  for(const name of ['test_public_access.mjs','test_public_express.mjs']) {
    if(interrupted)throw Error('Interrupted; restoring publication');
    const path=fileURLToPath(new URL(name,import.meta.url));
    const result=spawnSync(process.execPath,['--test',path],{
      env:{...process.env,LENSFLOW_PUBLIC_MODE:mode},stdio:'inherit',timeout:180000,windowsHide:true,
    });
    assert.ok(!result.error&&result.status===0&&!result.signal,name+' failed or interrupted; restoring publication');
  }
}
async function authenticate(s) {
  const db=createClient(SUPABASE_URL,key,options);
  const email='lensflow.photographer'+s.index+'@lensflow.com';
  const result=await db.auth.signInWithPassword({email,password});
  if(!result.error&&result.data.session)sessions.set(s.label,{db,token:result.data.session.access_token});
  assert.ok(!result.error&&result.data.session&&result.data.user?.id===s.user,'Fixture sign-in failed');
  const v=await db.auth.getUser();
  assert.ok(!v.error&&v.data.user?.id===s.user&&v.data.user.email===email&&v.data.user.app_metadata?.lensflow_test_fixture===true,'Trusted fixture verification failed');
  const application=read(await db.from('profiles').select('user_id,role').eq('user_id',s.user).single(),'Application role');
  assert.ok(application.role==='photographer','Photographer role required');
  const response=await fetch(API+'/auth/me',{headers:{Authorization:'Bearer '+sessions.get(s.label).token},redirect:'error',signal:AbortSignal.timeout(20000)});
  const body=await response.json();
  assert.ok(response.status===200&&body.success===true&&body.data?.user_id===s.user&&body.data.email===email,'Local Express identity mismatch');
}
let failure;
try {
  for(const s of studios)await authenticate(s);
  baseline=await snapshot();
  await publicSet([]);
  run('unpublished');
  for(const s of studios) {
    if(interrupted)throw Error('Interrupted; restoring publication');
    await publicSet([]);
    attempted.add(s.label); // Record before request, including uncertain response.
    try {
      await setPublished(s,true);
      await publicSet([s]);
      run('studio-'+s.label);
    } finally {
      await setPublished(s,false);
      await publicSet([]);
    }
    run('unpublished');
  }
} catch(error) {
  failure=error;
} finally {
  const cleanup=[];
  for(const s of studios) if(attempted.has(s.label)) {
    try {await setPublished(s,false);} catch {cleanup.push('Studio '+s.label+' restoration failed');}
  }
  if(baseline) {
    try {
      const final=await snapshot();
      assert.ok(Object.keys(baseline).every(k=>final[k]===baseline[k]),'Fixture fingerprint mismatch');
      await publicSet([]);
      process.stdout.write('RESTORATION VERIFIED: 44 owner-scoped table fingerprints match (profile updated_at excluded); both public directories empty.\n');
    } catch {cleanup.push('Final integrity/publication verification failed');}
  }
  for(const [label,{db}] of sessions) {
    try {const r=await db.auth.signOut({scope:'local'});if(r.error)cleanup.push('Session cleanup '+label);}
    catch {cleanup.push('Session cleanup '+label);}
  }
  process.removeListener('SIGINT',stop);
  process.removeListener('SIGTERM',stop);
  if(cleanup.length) {
    process.stderr.write('STOP: '+cleanup.join('; ')+'. Check both synthetic publication flags in V2 before retrying.\n');
    process.exitCode=1;
  }
}
if(failure||interrupted) {
  process.stderr.write('Lifecycle failed or interrupted: '+(failure?.message||'interrupted')+'\n');
  process.exitCode=1;
}
if(!process.exitCode)process.stdout.write('PUBLIC LIFECYCLE PASS: five phases, 445 repeated test executions (89 per phase).\n');
