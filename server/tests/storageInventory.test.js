import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {classifyStorageInventory} from '../src/storage/storageInventory.js';

const project_ref='dlkgkjhshybzhydfarhg';
const bucket='client-media',key='tenant/gallery/photo.jpg';
const ref={provider:'supabase',bucket,key,tenant:'tenant',state:'live',kind:'gallery_original',reference_id:'a',entity_id:'gallery',bytes:12};
const metadata={provider:'supabase',bucket,key,bytes:12};
const object={key,bytes:12};
const snapshot=overrides=>({schema_version:1,project_ref,buckets:[bucket,'photographer-website-media'],references:[],registry:[],legacy_metadata:[],...overrides});
const listing=objects=>[{provider:'supabase',bucket,complete:true,objects}];
const classify=(s,l)=>classifyStorageInventory(snapshot(s),l);
const expect=(s,l,kind)=>assert.equal(classify(s,l).classification_counts[kind],1);

test('matched legacy media does not authorize cutover',()=>{
 const r=classify({references:[ref],legacy_metadata:[metadata]},listing([object]));
 assert.equal(r.classification_counts.matched_live,1);
 assert.equal(r.cutover_authorized,false);
 assert.equal(r.all_provider_listings_complete,false);
 assert.equal(r.observed_physical_bytes,12);
});
test('complete listing distinguishes missing object from unknown evidence',()=>{
 expect({references:[ref],legacy_metadata:[metadata]},listing([]),'missing_object');
 expect({references:[ref],legacy_metadata:[metadata]},[],'provider_unverified');
});
test('provider-only objects do not acquire ownership from key',()=>{
 const r=classify({},listing([object]));
 assert.equal(r.objects[0].classification,'orphan_candidate');
 assert.equal(r.objects[0].tenant,null);
});
test('size mismatch and conflicting tenants are ambiguous',()=>{
 expect({references:[ref],legacy_metadata:[metadata]},listing([{...object,bytes:13}]),'ambiguous');
 expect({references:[ref,{...ref,tenant:'other'}],legacy_metadata:[metadata]},listing([object]),'ambiguous');
});
test('terminal staging absence is a normal lifecycle observation',()=>{
 expect({references:[{...ref,state:'completed',kind:'website_stage'}]},listing([]),'transient_absent');
});
test('unknown or signed URL is unresolved and not echoed',()=>{
 const r=classify({references:[{...ref,key:null,url:'https://example.com/file?token=test'}]},[]);
 assert.equal(r.classification_counts.unresolved_reference,1);
 assert.ok(!JSON.stringify(r).includes('token=test'));
});
test('known project public URL resolves only exact expected bucket',()=>{
 const b='photographer-website-media',k='tenant/hero/example.webp';
 const r={...ref,bucket:b,key:null,kind:'legacy_hero',url:'https://'+project_ref+'.supabase.co/storage/v1/object/public/'+b+'/'+k,bytes:null};
 expect({references:[r],legacy_metadata:[{provider:'supabase',bucket:b,key:k,bytes:10}]},[{provider:'supabase',bucket:b,complete:true,objects:[{key:k,bytes:10}]}],'matched_live');
 expect({references:[{...r,url:r.url.replace('/hero/','/hero%2F')}]},[],'unresolved_reference');
});
test('duplicate provider listing entries are ambiguous',()=>{
 expect({references:[ref],legacy_metadata:[metadata]},listing([object,object]),'ambiguous');
});
test('account avatars outside quota are classified separately',()=>{
 expect({references:[{...ref,key:null,kind:'avatar',tenant:null,url:'https://example.com/avatar'}]},[],'excluded');
});
test('incorrect project or repeated bucket listings fail closed',()=>{
 assert.throws(()=>classifyStorageInventory(snapshot({project_ref:'not-v2'}),[]),/INVALID_INVENTORY_INPUT/);
 assert.throws(()=>classify({},[...listing([]),...listing([])]),/INVALID_INVENTORY_INPUT/);
});

test('inventory CLI writes private report without shell redirection or overwriting evidence',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'lensflow-inventory-'));
 try{
  const input=join(dir,'snapshot.json'),provider=join(dir,'listings.json'),output=join(dir,'report.json.local');
  await writeFile(input,JSON.stringify(snapshot({references:[ref],legacy_metadata:[metadata]})));
  await writeFile(provider,JSON.stringify(listing([object])));
  const script=fileURLToPath(new URL('../scripts/storage-inventory.mjs',import.meta.url));
  const run=()=>spawnSync(process.execPath,[script,input,provider,'--output',output],{encoding:'utf8',env:{...process.env,NODE_ENV:'test',VERCEL:'0'}});
  const first=run();
  assert.equal(first.status,0,first.stderr);
  const original=await readFile(output,'utf8');
  assert.equal(JSON.parse(original).classification_counts.matched_live,1);
  assert.match(first.stdout,/report saved/);
  assert.equal(run().status,1);
  assert.equal(await readFile(output,'utf8'),original);
 }finally{await rm(dir,{recursive:true,force:true});}
});
