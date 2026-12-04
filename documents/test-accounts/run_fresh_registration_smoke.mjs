/**
 * V2.1.3: guarded fresh Auth identity integration, not public email delivery.
 * Run only against isolated LensFlow_V2, with local Express running.
 * Requires explicit opt-in and both modern API keys in local env files.
 * Uses admin-confirmed synthetic accounts, ordinary JWTs for all provisioning.
 */
import assert from 'node:assert/strict';
import {randomUUID, randomBytes} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';

const URL='https://dlkgkjhshybzhydfarhg.supabase.co';
const API='http://127.0.0.1:3001/api';
assert.equal(process.env.LENSFLOW_ENABLE_FRESH_REGISTRATION_TEST,'1','Explicit test opt-in required');
assert.equal(process.env.SUPABASE_URL,URL,'Only LensFlow_V2 permitted');
const pub=process.env.SUPABASE_PUBLISHABLE_KEY;
const secret=process.env.SUPABASE_SECRET_KEY;
assert.ok(/^sb_publishable_[A-Za-z0-9_-]+$/.test(pub??''),'V2 publishable key required');
assert.ok(/^sb_secret_[A-Za-z0-9_-]+$/.test(secret??''),'V2 secret key required');
assert.ok(!process.env.SUPABASE_SERVICE_ROLE_KEY,'Legacy privileged key forbidden');
const make=key=>createClient(URL,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const admin=make(secret);
const originalIds=['406e9fef-99c7-499f-a31c-a53e05e1865c','0d062ade-8b4e-47c0-b388-cf5bed73da68','2cb4fcb6-92e6-4ef9-be2f-29556bf70808','372518b6-6e4b-4444-8ef4-7795edc00fbc'].sort();
const run=randomUUID();
const password='Aa1!'+randomBytes(24).toString('base64url');
const created=[];
let passed=0;
function pass(label){passed++;console.log('PASS: '+label);}
function success(result,label){assert.ok(!result.error,label+' failed ('+(result.error?.code??'unknown')+')');return result.data;}
async function users(){
 const all=[];
 for(let page=1;;page++){
  const data=success(await admin.auth.admin.listUsers({page,perPage:100}),'List Auth users');
  all.push(...data.users);
  if(data.users.length<100)return all;
 }
}
const tables=['profiles','photographer_profiles','clients','payments','invoices'];
async function snapshot(){
 const result={};
 for(const table of tables){
  const data=success(await admin.from(table).select('*'),'Read '+table);
  result[table]=data.map(row=>JSON.stringify(row)).sort();
 }
 return result;
}
async function request(path,method,token){
 const headers={Accept:'application/json'};
 if(token)headers.Authorization='Bearer '+token;
 const res=await fetch(API+path,{method,headers,redirect:'error',signal:AbortSignal.timeout(20000)});
 assert.ok(res.headers.get('content-type')?.includes('application/json'),'Expected local JSON API');
 return {status:res.status,body:await res.json()};
}
async function create(label,metadata,confirmed=true){
 const email='lensflow-smoke-'+run+'-'+label+'@example.com';
 const marker={lensflow_registration_smoke:run};
 const data=success(await admin.auth.admin.createUser({email,password,email_confirm:confirmed,user_metadata:metadata,app_metadata:marker}),'Create '+label);
 const uid=data.user?.id;
 assert.ok(uid && !originalIds.includes(uid),'Unexpected new identity');
 const entry={uid,email,label,db:make(pub),signedIn:false};
 created.push(entry);
 assert.equal(data.user.email,email);
 assert.equal(data.user.app_metadata?.lensflow_registration_smoke,run);
 return entry;
}
async function signIn(entry){
 const data=success(await entry.db.auth.signInWithPassword({email:entry.email,password}),'Sign in '+entry.label);
 entry.signedIn=Boolean(data.session);
 assert.ok(data.session && data.user.id===entry.uid,'Incorrect session identity');
 const verified=success(await entry.db.auth.getUser(),'Verify '+entry.label);
 assert.equal(verified.user.id,entry.uid);
 assert.equal(verified.user.app_metadata?.lensflow_registration_smoke,run);
 entry.token=data.session.access_token;
}
async function absent(entry){
 for(const table of ['profiles','clients','photographer_profiles']){
  const rows=success(await admin.from(table).select('user_id').eq('user_id',entry.uid),'Check '+table);
  assert.equal(rows.length,0,'Unexpected identity record in '+table);
 }
}
async function provision(entry,role){
 const res=await request('/auth/signin-signup','POST',entry.token);
 assert.equal(res.status,200,'Express provisioning failed: '+(res.body.error?.code??'unknown'));
 assert.equal(res.body.success,true);
 assert.equal(res.body.data.user_id,entry.uid);
 assert.equal(res.body.data.role,role);
 assert.equal(res.body.data.first_name,'Smoke');
 assert.equal(res.body.data.email,entry.email);
 return res.body.data;
}
async function denied(entry,status,code){
 const res=await request('/auth/signin-signup','POST',entry.token);
 assert.equal(res.status,status);
 assert.equal(res.body.success,false);
 assert.equal(res.body.error?.code,code);
 await absent(entry);
}
async function retry(entry,expected){
 const results=await Promise.all([request('/auth/signin-signup','POST',entry.token),request('/auth/signin-signup','POST',entry.token),entry.db.rpc('complete_account_signup')]);
 for(const res of results.slice(0,2)){assert.equal(res.status,200);assert.deepEqual(res.body.data,expected);}
 assert.deepEqual(success(results[2],'Direct RPC retry'),expected);
}
const beforeUsers=await users();
assert.deepEqual(beforeUsers.map(u=>u.id).sort(),originalIds,'Unexpected Auth baseline; do not rerun until reviewed');
assert.ok(beforeUsers.every(u=>u.app_metadata?.lensflow_test_fixture===true),'Expected trusted fixtures only');
const baseline=await snapshot();
assert.equal(baseline.profiles.length,4);
assert.equal(baseline.clients.length,2);
assert.equal(baseline.photographer_profiles.length,2);
assert.ok(baseline.photographer_profiles.every(row=>JSON.parse(row).published===false));
assert.equal(baseline.payments.length,3);
assert.ok(baseline.invoices.some(row=>{const r=JSON.parse(row);return r.invoice_number==='V2-SEED-A-002'&&r.status==='paid';}));
const health=await request('/health','GET');
assert.equal(health.status,200);
assert.equal(health.body.message,'LensFlow API is running');
let failed=false;
try{
 const photo=await create('photo',{signup_type:'photographer',first_name:'Smoke',last_name:'Photo',business_name:'Registration Smoke '+run});
 await absent(photo);
 await signIn(photo);
 // Only mutate temporary identity's ordinary editable metadata.
 success(await photo.db.auth.updateUser({data:{signup_type:'client',first_name:'Changed',photographer_id:'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc'}}),'Edit temporary photographer metadata');
 const pp=await provision(photo,'photographer');
 const business=success(await photo.db.from('photographer_profiles').select('*').eq('user_id',photo.uid).single(),'Read new business');
 assert.equal(business.business_name,'Registration Smoke '+run);
 assert.equal(business.published,false);
 assert.equal(business.user_id,photo.uid);
 assert.equal(business.email,photo.email);
 assert.equal((await admin.from('clients').select('user_id').eq('user_id',photo.uid)).data?.length,0);
 pass('Fresh photographer provisioned from original registration intent');
 await retry(photo,pp);
 pass('Concurrent photographer retries preserve exact profile');
 const client=await create('client',{signup_type:'client',first_name:'Smoke',last_name:'Client',photographer_id:business.photographer_id});
 await signIn(client);
 await denied(client,422,'PHOTOGRAPHER_UNAVAILABLE');
 pass('Fresh client rejected while temporary photographer unpublished');
 // Publish ONLY the new disposable studio, never an existing fixture.
 const changed=success(await photo.db.from('photographer_profiles').update({published:true}).eq('user_id',photo.uid).eq('photographer_id',business.photographer_id).select('photographer_id,published').single(),'Publish temporary studio');
 assert.equal(changed.published,true);
 success(await client.db.auth.updateUser({data:{signup_type:'photographer',photographer_id:'14d412f6-f636-4d99-890b-17c039a2fde6',first_name:'Changed'}}),'Edit temporary client metadata');
 const cp=await provision(client,'client');
 const relation=success(await client.db.from('clients').select('*').eq('user_id',client.uid).single(),'Read new affiliation');
 assert.equal(relation.photographer_id,business.photographer_id);
 assert.equal(success(await admin.from('photographer_profiles').select('user_id').eq('user_id',client.uid),'Check opposite role').length,0);
 pass('Fresh client provisioned with original photographer affiliation');
 success(await photo.db.from('photographer_profiles').update({published:false}).eq('user_id',photo.uid).eq('photographer_id',business.photographer_id).select('published').single(),'Unpublish temporary studio');
 await retry(client,cp);
 pass('Concurrent client retries survive unpublication');
 const invalid=await create('invalid',{signup_type:'administrator',first_name:'Smoke',last_name:'Invalid'});
 await signIn(invalid);
 success(await invalid.db.auth.updateUser({data:{signup_type:'photographer',business_name:'Changed'}}),'Edit invalid intent metadata');
 await denied(invalid,409,'ACCOUNT_SETUP_REQUIRED');
 pass('Invalid initial intent cannot be repaired by metadata editing');
 const unconfirmed=await create('unconfirmed',{signup_type:'photographer',first_name:'Smoke',last_name:'Unconfirmed',business_name:'Unconfirmed Smoke'},false);
 const attempt=await unconfirmed.db.auth.signInWithPassword({email:unconfirmed.email,password});
 if(attempt.data?.session)unconfirmed.signedIn=true;
 assert.equal(attempt.error?.code,'email_not_confirmed','Email confirmation must be enforced');
 assert.ok(!attempt.data?.session);
 await absent(unconfirmed);
 pass('Unconfirmed Auth identity cannot sign in or provision');
 for(const table of ['profiles','clients','photographer_profiles']){
  const res=await invalid.db.from(table).insert({user_id:null});
  assert.equal(res.error?.code,'42501','Direct INSERT denied: '+table);
 }
 pass('Direct identity INSERT denied with fresh genuine JWT');
}catch(error){
 failed=true;
 // Never dump raw Auth responses, credentials or sessions.
 console.error('FAIL: '+(error instanceof assert.AssertionError?error.message.split('\n')[0]:'Integration operation failed'));
}finally{
 // Sign out before deletion; client record must be removed before its Auth user
 // because clients.user_id uses ON DELETE RESTRICT. Reverse creation order.
 for(const entry of [...created].reverse()){
  try{
   const user=success(await admin.auth.admin.getUserById(entry.uid),'Verify cleanup target').user;
   assert.ok(!originalIds.includes(entry.uid)&&user.id===entry.uid&&user.email===entry.email&&user.app_metadata?.lensflow_registration_smoke===run,'Cleanup target mismatch');
   if(entry.signedIn)success(await entry.db.auth.signOut({scope:'global'}),'Revoke temporary sessions');
   const links=success(await admin.from('clients').select('client_id,user_id').eq('user_id',entry.uid),'Read cleanup affiliation');
   for(const row of links){
    assert.equal(row.user_id,entry.uid);
    const removed=success(await admin.from('clients').delete().eq('client_id',row.client_id).eq('user_id',entry.uid).select('client_id'),'Delete temporary affiliation');
    assert.equal(removed.length,1);
   }
   success(await admin.auth.admin.deleteUser(entry.uid),'Delete temporary Auth identity');
   await absent(entry);
   console.log('CLEANED: '+entry.label);
  }catch{
   failed=true;
   console.error('CLEANUP REQUIRED: '+entry.label+' UID '+entry.uid+' run '+run);
  }
 }
 try{
  assert.deepEqual((await users()).map(u=>u.id).sort(),originalIds,'Auth baseline mismatch');
  assert.deepEqual(await snapshot(),baseline,'Application baseline mismatch');
  pass('Original Auth IDs and five application table snapshots preserved');
 }catch{
  failed=true;console.error('FAIL: baseline verification; stop and request privileged inspection before rerun');
 }
}
console.log('Grouped checks passed: '+passed+'/9');
if(failed||passed!==9)process.exitCode=1;
