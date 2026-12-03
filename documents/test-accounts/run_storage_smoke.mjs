/** Essential V2 private Storage smoke test. Synthetic fixtures only; real uploads, finally cleanup. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL='https://dlkgkjhshybzhydfarhg.supabase.co';
const API='http://127.0.0.1:3001/api';
const key=process.env.SUPABASE_PUBLISHABLE_KEY;
const password=process.env.TEST_ACCOUNT_PASSWORD;
assert.equal(process.env.SUPABASE_URL,SUPABASE_URL,'V2 only');
assert.ok(typeof key==='string'&&/^sb_publishable_[A-Za-z0-9_-]+$/.test(key),'Modern publishable key required');
assert.ok(typeof password==='string'&&password.length>=12,'Fixture password required');
assert.ok(!process.env.SUPABASE_SECRET_KEY&&!process.env.SUPABASE_SERVICE_ROLE_KEY,'No privileged keys');
assert.equal(process.env.LENSFLOW_ENABLE_STORAGE_SMOKE,'1','Explicit opt-in required');
const studios=[
  {label:'a',index:1,pid:'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc',uid:'406e9fef-99c7-499f-a31c-a53e05e1865c',cid:'e4eedc0c-5a41-4200-bce6-0098d453880b',cuid:'2cb4fcb6-92e6-4ef9-be2f-29556bf70808'},
  {label:'b',index:2,pid:'14d412f6-f636-4d99-890b-17c039a2fde6',uid:'0d062ade-8b4e-47c0-b388-cf5bed73da68',cid:'c7d21015-fe9b-49dc-89ed-43a735bfe177',cuid:'372518b6-6e4b-4444-8ef4-7795edc00fbc'},
];
const make=()=>createClient(SUPABASE_URL,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const anon=make(),sessions=[],fixtures=[];
const original=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGM0SpnGQApgIkn1qIZRDUNKAwDIQQFM/x7kSwAAAABJRU5ErkJggg==','base64');
const preview=Buffer.from('UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoQABAAAUAmJaACdLoB+AADsAD+6Di/+YJX5Bu1D/7B384D84D+igAA','base64');
let passed=0,failed=false,interrupted=false;
const stop=()=>{interrupted=true;};
process.on('SIGINT',stop);process.on('SIGTERM',stop);
function seed(s,t,n){
  const h=createHash('md5').update('lensflow-v2-seed-v1:'+s.label+':'+t+':'+n).digest('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
function read(r,label){assert.ok(!r.error,label+' failed ('+(r.error?.code||r.error?.statusCode||'unknown')+')');return r.data;}
function active(){assert.ok(!interrupted,'Interrupted; cleaning up');}
async function check(label,fn){active();await fn();passed++;process.stdout.write('PASS '+label+'\n');}
async function login(s,role){
  const db=make(),uid=role==='photographer'?s.uid:s.cuid,email='lensflow.'+role+s.index+(role==='photographer'?'@lensflow.com':'@example.com');
  const r=await db.auth.signInWithPassword({email,password});
  if(r.data?.session)sessions.push(db);
  assert.ok(!r.error&&r.data.session&&r.data.user?.id===uid,'Fixture login failed');
  const u=await db.auth.getUser();
  assert.ok(!u.error&&u.data.user?.id===uid&&u.data.user.email===email&&u.data.user.app_metadata?.lensflow_test_fixture===true,'Trusted fixture identity failed');
  const p=read(await db.from('profiles').select('role').eq('user_id',uid).single(),'Role');
  assert.equal(p.role,role,'Fixture role mismatch');
  const c=read(await db.from('clients').select('client_id,user_id,photographer_id').eq('client_id',s.cid).single(),'Client association');
  assert.ok(c.user_id===s.cuid&&c.photographer_id===s.pid,'Fixture relationship mismatch');
  const response=await fetch(API+'/auth/me',{headers:{Authorization:'Bearer '+r.data.session.access_token},redirect:'error',signal:AbortSignal.timeout(20000)});
  const body=await response.json();
  assert.ok(response.status===200&&body.success===true&&body.data?.user_id===uid,'Local Express identity mismatch');
  return {db,token:r.data.session.access_token};
}
async function preflight(s){
  const db=s.photo.db;
  const p=read(await db.from('photographer_profiles').select('user_id,slug,published').eq('photographer_id',s.pid).single(),'Studio');
  assert.ok(p.user_id===s.uid&&p.slug==='lensflow-test-studio-'+s.label&&p.published===false,'Unpublished studio required');
  const g=read(await db.from('galleries').select('gallery_id,photographer_id,client_id,booking_id,is_published,allow_downloads'),'Galleries');
  assert.equal(g.length,3,'Original gallery count');
  for(let n=1;n<=3;n++){
    const row=g.find(x=>x.gallery_id===seed(s,'galleries',n));
    assert.ok(row&&row.photographer_id===s.pid&&row.client_id===s.cid&&row.booking_id===seed(s,'bookings',n)&&row.is_published===(n>1)&&row.allow_downloads===(n>1),'Gallery fixture changed');
    const items=read(await db.storage.from('client-media').list(s.pid+'/'+row.gallery_id,{limit:100}),'Storage preflight');
    assert.equal(items.length,0,'Existing media: stop and inspect');
  }
  const m=await db.from('media').select('media_id',{count:'exact'});
  read(m,'Media preflight');assert.equal(m.count,0,'Existing media metadata');
  const i=read(await db.from('invoices').select('invoice_id,status,client_id').eq('invoice_id',seed(s,'invoices',3)).single(),'Paid invoice');
  const pay=read(await db.from('payments').select('invoice_id,client_id,status,paid_at').eq('payment_id',seed(s,'payments',1)).single(),'Payment');
  assert.ok(i.status==='paid'&&i.client_id===s.cid&&pay.invoice_id===i.invoice_id&&pay.client_id===s.cid&&pay.status==='successful'&&pay.paid_at,'Payment fixture mismatch');
}
async function add(s,n,downloadable){
  active();
  const id=randomUUID(),gid=seed(s,'galleries',n),prefix=s.pid+'/'+gid;
  const f={s,id,gid,path:prefix+'/smoke-'+id+'.png',preview:prefix+'/previews/'+id+'.webp',downloadable};
  fixtures.push(f);
  // Recovery manifest contains only synthetic object paths, never signed URLs or credentials.
  process.stdout.write('TEMP FIXTURE '+JSON.stringify({media_id:id,original:f.path,preview:f.preview})+'\n');
  const db=s.photo.db,bucket=db.storage.from('client-media');
  // Record attempted paths before uploads so uncertain responses can be cleaned up.
  read(await bucket.upload(f.path,original,{contentType:'image/png',upsert:false}),'Original upload');
  read(await bucket.upload(f.preview,preview,{contentType:'image/webp',upsert:false}),'Preview upload');
  read(await db.from('media').insert({media_id:id,gallery_id:gid,photographer_id:s.pid,file_name:'smoke-'+id+'.png',storage_path:f.path,thumbnail_path:f.preview,media_type:'image',mime_type:'image/png',file_size:original.length,is_downloadable:downloadable}).select('media_id').single(),'Media insert');
  return f;
}
function deniedStorage(r,label){
  const e=r.error,status=String(e?.statusCode??e?.status??'');
  // Storage intentionally masks inaccessible objects as not found; do not accept network/5xx/auth failures.
  assert.ok(e&&!r.data&&['400','403','404'].includes(status)&&/not found|not authorized|unauthorized|access denied|permission denied|row.level security/i.test(e.message||''),label+' expected Storage denial, got '+status);
}
async function fetchAsset(url,expected){
  assert.ok(typeof url==='string'&&url.startsWith(SUPABASE_URL+'/storage/v1/object/sign/client-media/'),'Expected V2 private signed URL');
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000)});
  assert.equal(response.status,200,'Signed asset fetch');
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(expected),'Unexpected asset bytes');
}
async function signed(db,path,allowed,bytes){
  const r=await db.storage.from('client-media').createSignedUrl(path,60);
  if(!allowed){deniedStorage(r,'Signing');return;}
  await fetchAsset(read(r,'Signing').signedUrl,bytes);
}
async function direct(db,path,allowed){
  const r=await db.storage.from('client-media').download(path);
  if(!allowed){deniedStorage(r,'Direct download');return;}
  assert.ok(Buffer.from(await read(r,'Direct download').arrayBuffer()).equals(original),'Original bytes mismatch');
}
async function galleryRequest(actor,f,suffix=''){
  const r=await fetch(API+'/client/galleries/'+f.gid+suffix,{headers:actor?{Authorization:'Bearer '+actor.token}:{},redirect:'error',signal:AbortSignal.timeout(20000)});
  return {status:r.status,body:await r.json()};
}
function deniedApi(r,status,code){assert.ok(r.status===status&&r.body?.success===false&&r.body.error?.code===code&&!Object.hasOwn(r.body,'data'),'Expected API denial '+status+' '+code);}
async function detail(actor,f,expected){
  const r=await galleryRequest(actor,f);
  assert.ok(r.status===200&&r.body.success===true&&r.body.data?.gallery?.gallery_id===f.gid,'Gallery detail failed');
  const m=r.body.data.media.find(x=>x.media_id===f.id);
  assert.ok(m&&!Object.hasOwn(m,'storage_path')&&!Object.hasOwn(m,'thumbnail_path'),'Missing media or raw paths exposed');
  await fetchAsset(m.previewUrl,expected);
}
async function download(actor,f,allowed){
  const r=await galleryRequest(actor,f,'/media/'+f.id+'/download');
  if(!allowed){deniedApi(r,403,'DOWNLOADS_DISABLED');return;}
  assert.ok(r.status===200&&r.body.success===true,'Download API failed');
  await fetchAsset(r.body.data.url,original);
}
try{
  for(const s of studios){s.photo=await login(s,'photographer');s.customer=await login(s,'client');await preflight(s);}
  const visible=read(await anon.from('photographer_profiles').select('photographer_id'),'Anonymous directory');
  assert.equal(visible.length,0,'Both studios must remain unpublished');
  const [a,b]=studios;
  const hidden=await add(a,1,true),unpaid=await add(a,2,true),paid=await add(a,3,true),view=await add(a,3,false),foreign=await add(b,3,true);
  await check('A photographer owns original',()=>direct(a.photo.db,paid.path,true));
  await check('B photographer owns original',()=>direct(b.photo.db,foreign.path,true));
  await check('A photographer cannot sign B original',()=>signed(a.photo.db,foreign.path,false));
  await check('B photographer cannot sign A original',()=>signed(b.photo.db,paid.path,false));
  await check('Client A unpublished gallery denied',async()=>{deniedApi(await galleryRequest(a.customer,hidden),404,'GALLERY_NOT_FOUND');await signed(a.customer.db,hidden.path,false);});
  await check('Client A unpaid gallery denied',async()=>{deniedApi(await galleryRequest(a.customer,unpaid),404,'GALLERY_NOT_FOUND');await signed(a.customer.db,unpaid.path,false);});
  await check('Client A paid original permitted',async()=>{await direct(a.customer.db,paid.path,true);await detail(a.customer,paid,original);await download(a.customer,paid,true);});
  await check('Client B paid original permitted',async()=>{await signed(b.customer.db,foreign.path,true,original);await download(b.customer,foreign,true);});
  await check('Client A view-only preview permitted',async()=>{await signed(a.customer.db,view.preview,true,preview);await detail(a.customer,view,preview);});
  await check('Client A view-only original denied',async()=>{await signed(a.customer.db,view.path,false);await direct(a.customer.db,view.path,false);await download(a.customer,view,false);});
  await check('Client A foreign gallery denied',async()=>{deniedApi(await galleryRequest(a.customer,foreign),404,'GALLERY_NOT_FOUND');await signed(a.customer.db,foreign.path,false);});
  await check('Client B foreign original denied',()=>signed(b.customer.db,paid.path,false));
  await check('Anonymous private original denied',async()=>{await signed(anon,paid.path,false);await direct(anon,paid.path,false);deniedApi(await galleryRequest(null,paid),401,'UNAUTHORIZED');});
  await check('Anonymous private preview denied',()=>signed(anon,view.preview,false));
}catch(e){failed=true;process.stderr.write('SMOKE FAILED: '+e.message+'\n');}
finally{
  for(const f of fixtures){
    try{
      const db=f.s.photo.db,bucket=db.storage.from('client-media');
      read(await bucket.remove([f.path,f.preview]),'Exact object cleanup');
      for(const path of [f.path,f.preview]){
        const slash=path.lastIndexOf('/');
        const rows=read(await bucket.list(path.slice(0,slash),{search:path.slice(slash+1),limit:100}),'Cleanup verification');
        assert.ok(!rows.some(x=>x.name===path.slice(slash+1)),'Object still present');
      }
      read(await db.from('media').delete().eq('media_id',f.id).eq('photographer_id',f.s.pid).eq('gallery_id',f.gid),'Exact metadata cleanup');
      const rows=read(await db.from('media').select('media_id').eq('media_id',f.id),'Metadata cleanup verification');
      assert.equal(rows.length,0,'Media remains');
    }catch{failed=true;process.stderr.write('CLEANUP REQUIRED: '+JSON.stringify({media_id:f.id,original:f.path,preview:f.preview})+'\n');}
  }
  for(const db of sessions){try{const r=await db.auth.signOut({scope:'local'});if(r.error)failed=true;}catch{failed=true;}}
  process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
}
if(failed||interrupted||passed!==14){process.exitCode=1;process.stderr.write('STOP: verify V2 media and Storage counts before rerunning.\n');}
else process.stdout.write('STORAGE SMOKE PASS: 14 scenarios; exact fixture cleanup verified.\n');
