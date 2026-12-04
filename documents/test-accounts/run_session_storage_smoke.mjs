// V2.1.5b.5.6d: genuine JWT private Storage smoke test. V2 fixtures only.
// Requires explicit opt-in. Never log tokens, passwords, links or response bodies.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const URL = 'https://dlkgkjhshybzhydfarhg.supabase.co';
assert.equal(process.env.LENSFLOW_ENABLE_SESSION_STORAGE_TEST, '1', 'Explicit opt-in required');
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
const objects = new Set();
const cleanup = [];
const run = randomUUID();
let passed=0, failed=false, stage='preflight';
function ok(r,label){if(r.error)throw new Error(label);return r.data;}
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

const bucket='client-media', marker='lensflow-storage-'+run;
const store=c=>c.storage.from(bucket);
const privileged=store(admin);
const options={contentType:'image/webp',cacheControl:'0',upsert:false};
// Fixed 1x1 lossless WebP image.
const image=Buffer.from('UklGRhwAAABXRUJQVlA4TA8AAAAvAAAAAAdQwIj+ByKi/wEA','base64');
// Use a valid PNG for the independent owner CRUD probe; two different valid PNGs.
const png1=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64');
const png2=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC','base64');
const pngOpts={contentType:'image/png',cacheControl:'0',upsert:false};
// Bypass CDN cache for direct object downloads, without changing their JWT.
async function freshFetch(input,init){
 const u=new globalThis.URL(typeof input==='string'?input:input.url??input.href);
 const method=(init?.method??input?.method??'GET').toUpperCase();
 if(method==='GET'&&u.origin===URL&&u.pathname.startsWith('/storage/v1/object/')&&!u.pathname.includes('/list/')){
  u.searchParams.set('cacheNonce',randomUUID());
  return fetch(u.toString(),{...init,cache:'no-store'});
 }
 return fetch(input,init);
}
function access(token){
 return store(createClient(URL,pub,{global:{fetch:freshFetch,headers:token?{Authorization:'Bearer '+token}:{}},auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}}));
}
function denial(r){
 assert.ok(r.error,'Expected Storage denial');
 const status=Number(r.error.statusCode??r.error.status);
 const code=String(r.error.code??r.error.error??'');
 assert.ok([401,403,404].includes(status)||['AccessDenied','Unauthorized','InvalidJWT','NoSuchKey','not_found','42501'].includes(code),'Unexpected Storage error category: '+status);
}
async function bytes(s,path,expected){
 const r=await s.download(path);
 if(r.error){console.error('Download failed; status='+String(r.error.statusCode??r.error.status??'unknown'));throw new Error('Download failed');}
 const actual=Buffer.from(await r.data.arrayBuffer());
 if(!actual.equals(expected))console.error('Byte mismatch: expected length='+expected.length+' actual length='+actual.length+' matches initial PNG='+actual.equals(png1)+' matches replacement PNG='+actual.equals(png2));
 assert.ok(actual.equals(expected),'File content mismatch');
}
async function upload(s,path,body=image,opts=options){
 objects.add(path);return s.upload(path,body,opts);
}
async function listed(s,path,expected){
 const i=path.lastIndexOf('/'),folder=path.slice(0,i),name=path.slice(i+1);
 const data=ok(await s.list(folder,{limit:100,search:name}),'List');
 assert.equal(data.some(x=>x.name===name),expected);
}
async function sign(s,path,seconds=120){
 const d=ok(await s.createSignedUrl(path,seconds),'Sign');
 assert.ok(d.signedUrl);const u=new globalThis.URL(d.signedUrl);assert.equal(u.origin,URL);return d.signedUrl;
}
async function signedBytes(url,expected){
 const u=new globalThis.URL(url);u.searchParams.set('cacheNonce',randomUUID());
 const r=await fetch(u.toString(),{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
 assert.equal(r.status,200);assert.deepEqual(Buffer.from(await r.arrayBuffer()),expected);
}
async function insert(table,key,row){
 cleanup.push({table,key,id:row[key]});
 ok(await admin.from(table).insert(row),'Insert '+table);
}
async function snapshot(){
 const out={};
 for(const [table,key] of [['profiles','user_id'],['photographer_profiles','photographer_id'],['clients','client_id'],['services','service_id'],['bookings','booking_id'],['galleries','gallery_id'],['invoices','invoice_id'],['payments','payment_id'],['media','media_id']]){
  out[table]=ok(await admin.from(table).select('*').order(key),'Snapshot '+table);
 }
 return out;
}
function paid(g,base){
 return base.invoices.some(i=>i.booking_id===g.booking_id&&i.client_id===g.client_id&&i.photographer_id===g.photographer_id&&i.status==='paid'&&base.payments.some(p=>p.invoice_id===i.invoice_id&&p.client_id===g.client_id&&p.status==='successful'&&p.paid_at!==null));
}
async function newGallery(tenant,client,service,published,downloads,paymentMode){
 const booking_id=randomUUID(),gallery_id=randomUUID(),invoice_id=randomUUID();
 const owner={photographer_id:tenant,client_id:client,booking_id};
 await insert('bookings','booking_id',{...owner,service_id:service,booking_date:'2020-01-01',start_time:'09:00',end_time:'10:00',status:'completed',total_amount:10,notes:marker});
 await insert('galleries','gallery_id',{...owner,gallery_id,name:marker,is_published:published,allow_downloads:downloads});
 await insert('invoices','invoice_id',{...owner,invoice_id,invoice_number:'TEST-'+randomUUID().slice(0,12),subtotal:10,total_amount:10,tax_amount:0,status:'paid',notes:marker});
 if(paymentMode!=='missing'){
  const payment_id=randomUUID();
  await insert('payments','payment_id',{payment_id,invoice_id,client_id:client,amount:10,currency:'NZD',payment_method:'manual',status:'successful',paid_at:paymentMode==='dated'?new Date().toISOString():null});
 }
 return {gallery_id,photographer_id:tenant,client_id:client};
}
async function media(g,owner,downloadable=true,canonical=true){
 const media_id=randomUUID(),root=g.photographer_id+'/'+g.gallery_id;
 const original=root+'/'+marker+'/'+media_id+'.webp';
 const preview=canonical?root+'/previews/'+media_id+'.webp':root+'/previews/'+media_id+'-wrong.webp';
 await insert('media','media_id',{media_id,gallery_id:g.gallery_id,photographer_id:g.photographer_id,file_name:marker+'.webp',storage_path:original,thumbnail_path:preview,media_type:'image',mime_type:'image/webp',file_size:image.length,is_downloadable:downloadable});
 ok(await upload(owner,original),'Owner original upload');ok(await upload(owner,preview),'Owner preview upload');
 // Prove the objects exist before any negative client assertion.
 await bytes(owner,original,image);await bytes(owner,preview,image);
 return {original,preview};
}
async function entitlement(label,s,m,preview,original){
 for(const [kind,path,allowed] of [['preview',m.preview,preview],['original',m.original,original]]){
  await check(label+' '+kind+' download '+(allowed?'allowed':'denied'),async()=>{if(allowed)await bytes(s,path,image);else denial(await s.download(path));});
  await check(label+' '+kind+' signed URL '+(allowed?'allowed':'denied'),async()=>{if(allowed)await signedBytes(await sign(s,path),image);else denial(await s.createSignedUrl(path,60));});
 }
}
async function ownerDenied(label,s,path,root,owner){
 const attempted=root+'/'+randomUUID()+'.png';
 await check(label+' upload denied',async()=>denial(await upload(s,attempted,png1,pngOpts)));
 await check(label+' download denied',async()=>denial(await s.download(path)));
 await check(label+' list hidden',async()=>{const i=path.lastIndexOf('/');const r=await s.list(path.slice(0,i),{limit:100,search:path.slice(i+1)});if(r.error)denial(r);else assert.ok(!r.data.some(x=>x.name===path.slice(i+1)));});
 await check(label+' update denied',async()=>{const r=await s.update(path,png1,pngOpts);if(r.error)denial(r);else await bytes(owner,path,png2);});
 await check(label+' delete denied',async()=>{const r=await s.remove([path]);if(r.error)denial(r);else assert.ok(Array.isArray(r.data)&&!r.data.some(x=>x.name===path));});
 await check(label+' signed URL denied',async()=>denial(await s.createSignedUrl(path,60)));
 await check(label+' protected bytes unchanged',async()=>bytes(owner,path,png2));
}
let before;
try{
 stage='trusted fixture inventory';const users=await inventory();
 stage='fixture password configuration';assert.ok(fixtures.every(f=>fixturePassword(f[0])));
 stage='private bucket preflight';const b=ok(await admin.storage.getBucket(bucket),'Bucket');assert.equal(b.public,false);
 stage='original dataset snapshot';before=await snapshot();
 const sessions=[];
 for(const f of fixtures){stage=f[0]+' password sign-in';sessions.push(await signIn(f,users.find(u=>u.id===f[1])));}
 const [a,b2,c,d]=sessions;const tok=s=>s.session.access_token;
 const A=access(tok(a)),B=access(tok(b2)),C=access(tok(c)),D=access(tok(d)),anon=access(null);
 const ta=fixtures[0][3],tb=fixtures[1][3];
 const ga=before.galleries.find(g=>g.photographer_id===ta&&g.is_published&&g.allow_downloads&&paid(g,before));
 const gb=before.galleries.find(g=>g.photographer_id===tb&&g.is_published&&g.allow_downloads&&paid(g,before));
 const unpaid=before.galleries.find(g=>g.photographer_id===tb&&g.is_published&&!paid(g,before));
 const unpublished=before.galleries.find(g=>g.photographer_id===ta&&!g.is_published&&!paid(g,before));
 assert.ok(ga&&gb&&unpaid&&unpublished);
 const root=ta+'/'+ga.gallery_id+'/'+marker,path=root+'/owner.png';
 await check('owner upload',async()=>ok(await upload(A,path,png1,pngOpts),'Upload'));
 await check('owner download',async()=>bytes(A,path,png1));
 await check('owner list',async()=>listed(A,path,true));
 await check('owner update',async()=>ok(await A.update(path,png2,pngOpts),'Update'));
 await check('owner updated bytes',async()=>bytes(A,path,png2));
 await check('owner signed URL retrieval',async()=>signedBytes(await sign(A,path),png2));
 await ownerDenied('other photographer',B,path,root,A);
 await ownerDenied('client cannot manage unregistered object',C,path,root,A);
 await check('mismatched photographer and gallery upload denied',async()=>denial(await upload(A,ta+'/'+gb.gallery_id+'/'+marker+'/wrong.png',png1,pngOpts)));
 await check('anonymous private download denied',async()=>denial(await anon.download(path)));
 await check('anonymous signed URL denied',async()=>denial(await anon.createSignedUrl(path,60)));
 await check('invalid JWT private download denied',async()=>denial(await access('invalid-token').download(path)));
 stage='existing gallery media fixtures';
 const ma=await media(ga,A),mb=await media(gb,B),mu=await media(unpaid,B),mn=await media(unpublished,A);
 await entitlement('client A paid published',C,ma,true,true);
 await entitlement('client B paid published',D,mb,true,true);
 await entitlement('client B unpaid published',D,mu,false,false);
 await entitlement('client A unpaid unpublished',C,mn,false,false);
 await entitlement('client A other tenant',C,mb,false,false);
 await entitlement('client B other tenant',D,ma,false,false);
 stage='disposable entitlement galleries';
 const service=before.services.find(s=>s.photographer_id===ta);assert.ok(service);
 const locked=await newGallery(ta,ga.client_id,service.service_id,true,false,'dated');
 const hidden=await newGallery(ta,ga.client_id,service.service_id,false,true,'dated');
 const missing=await newGallery(ta,ga.client_id,service.service_id,true,true,'missing');
 const undated=await newGallery(ta,ga.client_id,service.service_id,true,true,'undated');
 await entitlement('gallery downloads disabled',C,await media(locked,A),true,false);
 await entitlement('paid unpublished',C,await media(hidden,A),false,false);
 await entitlement('paid invoice without payment',C,await media(missing,A),false,false);
 await entitlement('successful payment without timestamp',C,await media(undated,A),false,false);
 await entitlement('media not downloadable',C,await media(ga,A,false),true,false);
 await entitlement('noncanonical preview',C,await media(ga,A,true,false),false,true);
 for(const [idx,probe] of [[0,path],[2,ma.preview]]){
  const u=users.find(x=>x.id===fixtures[idx][1]);
  for(const type of ['magiclink','recovery']){
   stage=fixtures[idx][0]+' '+type+' sign-in';
   const s=await restricted(u,type);
   assert.notEqual(s.evidence.session_id,sessions[idx].evidence.session_id);
   for(const [label,jwt] of [[type,tok(s)]]){
    const st=access(jwt);
    if(idx===0)await ownerDenied(fixtures[idx][0]+' '+label,st,path,root,A);
    else await entitlement(fixtures[idx][0]+' '+label,st,ma,false,false);
   }
   const fresh=ok(await s.c.auth.refreshSession(),'Restricted refresh').session;
   assert.equal(claims(fresh,u.id).session_id,s.evidence.session_id);
   const st=access(fresh.access_token);
   if(idx===0)await ownerDenied(fixtures[idx][0]+' refreshed '+type,st,path,root,A);
   else await entitlement(fixtures[idx][0]+' refreshed '+type,st,ma,false,false);
   ok(await s.c.auth.signOut({scope:'local'}),'Local sign-out');
  }
 }
 stage='password refresh';
 const fresh=ok(await a.c.auth.refreshSession(),'Password refresh').session;
 assert.equal(claims(fresh,fixtures[0][1]).session_id,a.evidence.session_id);
 const AF=access(fresh.access_token);
 await check('refreshed owner download',async()=>bytes(AF,path,png2));
 await check('owner delete',async()=>ok(await AF.remove([path]),'Owner delete'));
 await check('owner deletion verified',async()=>listed(privileged,path,false));
 const signed=await sign(AF,ma.original,120);
 await check('signed URL before revocation',async()=>signedBytes(signed,image));
 await check('owner local sign-out',async()=>ok(await a.c.auth.signOut({scope:'local'}),'Sign-out'));
 await check('revoked owner download denied',async()=>denial(await AF.download(ma.original)));
 await check('revoked owner signing denied',async()=>denial(await AF.createSignedUrl(ma.original,60)));
 await check('previous signed URL survives session revocation',async()=>signedBytes(signed,image));
 const expiry=await sign(C,ma.preview,10);
 await check('short signed URL initially usable',async()=>signedBytes(expiry,image));
 await new Promise(resolve=>setTimeout(resolve,12000));
 await check('expired signed URL denied',async()=>{const u=new globalThis.URL(expiry);u.searchParams.set('cacheNonce',randomUUID());const r=await fetch(u.toString(),{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});assert.ok([400,401,403,404].includes(r.status));});
 await check('client local sign-out',async()=>ok(await c.c.auth.signOut({scope:'local'}),'Sign-out'));
 await check('revoked client preview denied',async()=>denial(await C.download(ma.preview)));
 await check('revoked client signing denied',async()=>denial(await C.createSignedUrl(ma.preview,60)));
}catch(error){failed=true;console.error('FAIL: '+stage+'; cleanup follows.');}
finally{
 // Remove physical objects first, never issue SQL deletes against storage.objects.
 for(const path of objects){
  try{ok(await privileged.remove([path]),'Remove object');await listed(privileged,path,false);}
  catch{failed=true;console.error('CLEANUP REQUIRED: '+bucket+'/'+path);}
 }
 for(const item of cleanup.reverse()){
  try{ok(await admin.from(item.table).delete().eq(item.key,item.id),'Cleanup');assert.equal(ok(await admin.from(item.table).select(item.key).eq(item.key,item.id),'Verify cleanup').length,0);}
  catch{failed=true;console.error('CLEANUP REQUIRED: '+item.table+' '+item.id);}
 }
 for(const c of clients){try{const r=await c.auth.signOut({scope:'local'});if(r.error&&r.error.code!=='session_not_found'&&r.error.name!=='AuthSessionMissingError')throw new Error();}catch{failed=true;console.error('CLEANUP: local session sign-out failed');}}
 try{await inventory();if(before)assert.deepEqual(await snapshot(),before);console.log('CLEANED: original fixture inventory and business rows preserved; tracked objects absent.');}catch{failed=true;console.error('CLEANUP: original fixture verification failed');}
}
console.log('Checks passed: '+passed);
if(failed)process.exitCode=1;
