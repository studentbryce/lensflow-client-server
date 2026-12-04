// V2.1.5b.3 deployed RPC smoke test. No email delivery, no password changes, no app provisioning.
// Only run with explicit opt-in and local V2 credentials. Never print tokens or links.
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
const URL='https://dlkgkjhshybzhydfarhg.supabase.co';
assert.equal(process.env.LENSFLOW_ENABLE_SESSION_RPC_TEST,'1','Explicit opt-in required');
assert.equal(process.env.SUPABASE_URL,URL,'V2 target required');
const pub=process.env.SUPABASE_PUBLISHABLE_KEY,secret=process.env.SUPABASE_SECRET_KEY;
assert.ok(/^sb_publishable_[A-Za-z0-9_-]+$/.test(pub??''),'V2 publishable key required');
assert.ok(/^sb_secret_[A-Za-z0-9_-]+$/.test(secret??''),'V2 secret key required');
const make=key=>createClient(URL,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const admin=make(secret), ordinary=make(pub), recovery=make(pub);
const originals=['406e9fef-99c7-499f-a31c-a53e05e1865c','0d062ade-8b4e-47c0-b388-cf5bed73da68','2cb4fcb6-92e6-4ef9-be2f-29556bf70808','372518b6-6e4b-4444-8ef4-7795edc00fbc'].sort();
function ok(result,label){if(result.error)throw new Error(label+' failed ('+(result.error.code??'unknown')+')');return result.data;}
async function baseline(){
 const data=ok(await admin.auth.admin.listUsers({page:1,perPage:100}),'Auth inventory');
 assert.deepEqual(data.users.map(u=>u.id).sort(),originals,'Unexpected Auth inventory; stop');
 assert.ok(data.users.every(u=>u.app_metadata?.lensflow_test_fixture===true),'Trusted fixtures required');
}
const run=randomUUID(),email='lensflow-session-'+run+'@example.com',password='Aa1!'+randomBytes(24).toString('base64url');
let uid,failed=false;
const sessions=[];

async function check(label,token,expected){
 const client=createClient(URL,pub,{global:{headers:{Authorization:'Bearer '+token}},auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
 const result=await client.rpc('is_application_session');
 assert.equal(result.error,null,label+' RPC must succeed');
 assert.equal(result.data,expected,label+' authorization mismatch');
 console.log('PASS: '+label);
}
function evidence(label,session){
 assert.ok(session?.access_token&&session.user?.id===uid,'Unexpected session identity');
 const claims=JSON.parse(Buffer.from(session.access_token.split('.')[1],'base64url').toString('utf8'));
 assert.equal(claims.sub,uid);
 assert.match(claims.session_id,/^[0-9a-f-]{36}$/i);
 console.log(JSON.stringify({label,session_id:claims.session_id,aal:claims.aal,methods:Array.isArray(claims.amr)?claims.amr.map(x=>x.method):[],is_anonymous:claims.is_anonymous}));
 return claims.session_id;
}
try{
 await baseline();
 const user=ok(await admin.auth.admin.createUser({email,password,email_confirm:true,app_metadata:{lensflow_session_probe:run}}),'Create disposable identity').user;
 uid=user?.id;
 assert.ok(uid&&!originals.includes(uid)&&user.email===email&&user.app_metadata?.lensflow_session_probe===run,'Unexpected disposable identity');
 console.log('Probe identity ID: '+uid);
 const normal=ok(await ordinary.auth.signInWithPassword({email,password}),'Password sign-in').session;
 sessions.push(ordinary);
 const normalId=evidence('password',normal);
 const link=ok(await admin.auth.admin.generateLink({type:'recovery',email}),'Generate recovery credential');
 assert.equal(link.user?.id,uid);
 assert.ok(link.properties?.hashed_token,'Recovery token missing');
 const recovered=ok(await recovery.auth.verifyOtp({type:'recovery',token_hash:link.properties.hashed_token}),'Redeem recovery credential').session;
 sessions.push(recovery);
 const recoveryId=evidence('recovery',recovered);
 assert.notEqual(normalId,recoveryId);
 const refreshed=ok(await recovery.auth.refreshSession(),'Refresh recovery').session;
 assert.equal(evidence('recovery_refreshed',refreshed),recoveryId);
 await check('password session allowed',normal.access_token,true);
 await check('recovery session denied',recovered.access_token,false);
 await check('refreshed recovery session denied',refreshed.access_token,false);
 const renewed=ok(await ordinary.auth.refreshSession(),'Refresh password').session;
 assert.equal(evidence('password_refreshed',renewed),normalId);
 await check('refreshed password session allowed',renewed.access_token,true);
 const anonymous=await make(pub).rpc('is_application_session');
 assert.ok(anonymous.error&&['42501','PGRST202'].includes(anonymous.error.code),'Anonymous RPC must be denied');
 console.log('PASS: anonymous RPC denied');
 ok(await recovery.auth.signOut({scope:'global'}),'Global sign-out');
 console.log('REVOKED CHECKPOINT: global sign-out succeeded.');
 for(const [label,session] of [['password',normal],['password_refreshed',renewed],['recovery_refreshed',refreshed]]){
  const client=createClient(URL,pub,{global:{headers:{Authorization:'Bearer '+session.access_token}},auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  const result=await client.rpc('is_application_session');
  assert.ok((!result.error&&result.data===false)||(result.error&&result.status===401),label+' revoked session must be denied');
  console.log('PASS: '+label+' revoked session denied');
 }
}catch(error){
 failed=true;console.error('Probe failed; cleanup will run. '+(error instanceof assert.AssertionError?'Assertion failed.': 'Operation failed.'));
}finally{
 if(uid&&!originals.includes(uid)){
  try{
   const user=ok(await admin.auth.admin.getUserById(uid),'Inspect cleanup target').user;
   assert.equal(user.email,email);assert.equal(user.app_metadata?.lensflow_session_probe,run);
   for(const client of sessions){await client.auth.signOut({scope:'local'});}
   ok(await admin.auth.admin.deleteUser(uid),'Delete probe identity');
   await baseline();
   console.log('CLEANED: disposable identity; original Auth inventory preserved.');
  }catch{failed=true;console.error('CLEANUP REQUIRED: identity '+uid+' run '+run+'; do not rerun.');}
 }
}
if(failed)process.exitCode=1;
