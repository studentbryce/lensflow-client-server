/**
 * V2.1.2: genuine existing-account provisioning and HTTP smoke test.
 * Uses only the V2 publishable key and existing synthetic fixture password.
 * No new users, business records or payment changes; no metadata mutation.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';

const URL='https://dlkgkjhshybzhydfarhg.supabase.co';
const API='http://127.0.0.1:3001/api';
const key=process.env.SUPABASE_PUBLISHABLE_KEY;
const password=process.env.TEST_ACCOUNT_PASSWORD;
assert.equal(process.env.SUPABASE_URL,URL,'V2 target required');
assert.ok(/^sb_publishable_[A-Za-z0-9_-]+$/.test(key??''),'Publishable key required');
assert.ok(typeof password==='string' && password.length>=12,'Fixture password required');
assert.ok(!process.env.SUPABASE_SECRET_KEY && !process.env.SUPABASE_SERVICE_ROLE_KEY,'Privileged keys forbidden');
const actors=[
 ['photographer A','lensflow.photographer1@lensflow.com','406e9fef-99c7-499f-a31c-a53e05e1865c','photographer','c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc'],
 ['photographer B','lensflow.photographer2@lensflow.com','0d062ade-8b4e-47c0-b388-cf5bed73da68','photographer','14d412f6-f636-4d99-890b-17c039a2fde6'],
 ['client A','lensflow.client1@example.com','2cb4fcb6-92e6-4ef9-be2f-29556bf70808','client','c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc'],
 ['client B','lensflow.client2@example.com','372518b6-6e4b-4444-8ef4-7795edc00fbc','client','14d412f6-f636-4d99-890b-17c039a2fde6'],
];
const makeClient=()=>createClient(URL,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
async function request(path,method,token){
 const headers={Accept:'application/json'};
 if(token)headers.Authorization='Bearer '+token;
 const res=await fetch(API+path,{method,headers,redirect:'error',signal:AbortSignal.timeout(20000)});
 assert.ok(res.headers.get('content-type')?.includes('application/json'),'Expected local JSON API');
 return {status:res.status,body:await res.json()};
}
test('anonymous Data API and Express provisioning denied',{timeout:30000},async()=>{
 const db=makeClient();
 const result=await db.rpc('complete_account_signup');
 assert.ok(result.error,'Anonymous provisioning RPC must fail');
 const res=await request('/auth/signin-signup','POST');
 assert.equal(res.status,401);
 assert.equal(res.body.success,false);
 assert.equal(res.body.error?.code,'UNAUTHORIZED');
});
for(const [label,email,uid,role,studio] of actors){
 test(label+': genuine JWT, own RPC, Express retry, stable affiliation and direct INSERT denial',{timeout:60000},async()=>{
  const db=makeClient();
  try{
   const auth=await db.auth.signInWithPassword({email,password});
   assert.ok(!auth.error && auth.data.session && auth.data.user?.id===uid,label+' sign-in failed');
   const verified=await db.auth.getUser();
   assert.ok(!verified.error && verified.data.user?.id===uid && verified.data.user.app_metadata?.lensflow_test_fixture===true,'Expected trusted fixture');
   const token=auth.data.session.access_token;
   const before=await db.from('profiles').select('*').eq('user_id',uid).single();
   assert.ok(!before.error && before.data.role===role,'Expected own profile');
   const table=role==='client'?'clients':'photographer_profiles';
   const fields=role==='client'?'client_id,user_id,photographer_id':'user_id,photographer_id,published';
   const ownBefore=await db.from(table).select(fields).eq('user_id',uid).single();
   assert.ok(!ownBefore.error && ownBefore.data.photographer_id===studio,'Expected own affiliation');
   const rpc=await db.rpc('complete_account_signup');
   assert.ok(!rpc.error,'Authenticated RPC failed: '+(rpc.error?.code??'unknown'));
   assert.deepEqual(rpc.data,before.data,'RPC must return exact established profile');
   for(let i=0;i<2;i++){
    const res=await request('/auth/signin-signup','POST',token);
    assert.equal(res.status,200,'Express provisioning status');
    assert.equal(res.body.success,true,'Express provisioning envelope');
    assert.deepEqual(res.body.data,before.data,'Express retry must preserve profile');
   }
   const profile=await request('/auth/profile','GET',token);
   assert.equal(profile.status,200);
   assert.deepEqual(profile.body.data,before.data);
   // Null user_id deliberately cannot create a valid row even if permissions regress.
   // Require privilege denial, not a constraint violation.
   for(const tableName of ['profiles','clients','photographer_profiles']){
    const denied=await db.from(tableName).insert({user_id:null});
    assert.equal(denied.error?.code,'42501',tableName+' direct INSERT must be denied');
   }
   const ownAfter=await db.from(table).select(fields).eq('user_id',uid).single();
   assert.ok(!ownAfter.error);
   assert.deepEqual(ownAfter.data,ownBefore.data,'Affiliation changed unexpectedly');
  }finally{
   const {error}=await db.auth.signOut({scope:'local'});
   assert.ok(!error,'Local test session cleanup failed');
  }
 });
}
