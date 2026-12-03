// Rename only existing synthetic photographer identities; use the supported Auth Admin API.
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
const url='https://dlkgkjhshybzhydfarhg.supabase.co';
const key=process.env.SUPABASE_SECRET_KEY;
assert.equal(process.env.SUPABASE_URL,url,'V2 only');
assert.ok(typeof key==='string'&&/^sb_secret_[A-Za-z0-9_-]+$/.test(key),'V2 secret key required');
assert.equal(process.env.LENSFLOW_ENABLE_FIXTURE_EMAIL_CHANGE,'1','Explicit opt-in required');
const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const fixtures=[
  {id:'406e9fef-99c7-499f-a31c-a53e05e1865c',pid:'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc',n:1},
  {id:'0d062ade-8b4e-47c0-b388-cf5bed73da68',pid:'14d412f6-f636-4d99-890b-17c039a2fde6',n:2},
].map(s=>({...s,old:'lensflow.photographer'+s.n+'@example.com',email:'lensflow.photographer'+s.n+'@lensflow.com'}));
function read(r,label){assert.ok(!r.error,label+' failed ('+(r.error?.code||'unknown')+')');return r.data;}
const users=read(await db.auth.admin.listUsers({page:1,perPage:100}),'Auth preflight').users;
assert.ok(users.length===4&&users.every(u=>u.app_metadata?.lensflow_test_fixture===true),'Expected exactly four synthetic users');
for(const s of fixtures){
  const u=users.find(u=>u.id===s.id);
  assert.ok(u&&[s.old,s.email].includes(u.email)&&!users.some(x=>x.id!==s.id&&x.email===s.email),'Auth identity/email collision');
  const p=read(await db.from('profiles').select('role,email').eq('user_id',s.id).single(),'Profile');
  const b=read(await db.from('photographer_profiles').select('user_id,email,published,slug').eq('photographer_id',s.pid).single(),'Business');
  assert.ok(p.role==='photographer'&&[s.old,s.email].includes(p.email)&&b.user_id===s.id&&[s.old,s.email].includes(b.email)&&b.published===false&&b.slug==='lensflow-test-studio-'+(s.n===1?'a':'b'),'Fixture profile mismatch');
}
for(const s of fixtures){
  const u=read(await db.auth.admin.getUserById(s.id),'Auth lookup').user;
  if(u.email!==s.email)read(await db.auth.admin.updateUserById(s.id,{email:s.email,email_confirm:true}),'Auth email update');
  read(await db.from('profiles').update({email:s.email}).eq('user_id',s.id).eq('role','photographer').in('email',[s.old,s.email]).select('user_id').single(),'Application email update');
  read(await db.from('photographer_profiles').update({email:s.email}).eq('photographer_id',s.pid).eq('user_id',s.id).in('email',[s.old,s.email]).select('photographer_id').single(),'Business email update');
  const verified=read(await db.auth.admin.getUserById(s.id),'Auth verification').user;
  const p=read(await db.from('profiles').select('email').eq('user_id',s.id).single(),'Profile verification');
  const b=read(await db.from('photographer_profiles').select('email').eq('photographer_id',s.pid).single(),'Business verification');
  assert.ok(verified.id===s.id&&verified.email===s.email&&p.email===s.email&&b.email===s.email,'Email verification failed');
  process.stdout.write('VERIFIED '+s.email+'\n');
}
process.stdout.write('Both photographer emails updated; IDs and passwords preserved.\n');
