import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openR2Storage} from '../src/storage/r2Storage.js';
async function main(){
 if(process.env.LENSFLOW_ENABLE_R2_SMOKE!=='1'||process.env.MEDIA_STORAGE_PROVIDER!=='supabase')throw new Error('Enable the opt-in smoke test and keep Supabase active.');
 const provider=await openR2Storage();
 const key='__lensflow_v2_sdk_smoke__/'+randomUUID()+'.txt';
 const source={category:'gallery',key},target={category:'portfolio',key};
 const payload=Buffer.from('LensFlow V2 SDK smoke '+randomUUID());
 const touched=[];
 let failed=false;
 try{
  touched.push(source);
  const info=await provider.put(source,payload,{type:'text/plain'});
  assert.equal(info.size,payload.length);assert.ok(info.etag);
  console.log('PASS: SDK upload and verified metadata');
  const object=await provider.read(source,{ifMatch:info.etag});
  assert.deepEqual(Buffer.from(await object.body.transformToByteArray()),payload);
  console.log('PASS: SDK read-back');
  const signed=await provider.signRead(source,{expiresIn:60});
  const response=await fetch(signed.url,{signal:AbortSignal.timeout(15000)});
  assert.equal(response.status,200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),payload);
  console.log('PASS: SDK presigned read');
  touched.push(target);
  const copy=await provider.copy(source,target,{sourceEtag:info.etag});
  assert.equal(copy.size,payload.length);
  const copied=await provider.read(target);
  assert.deepEqual(Buffer.from(await copied.body.transformToByteArray()),payload);
  console.log('PASS: SDK conditional cross-bucket copy');
 }catch{failed=true;console.error('FAIL: SDK operation; inspect configuration or report last PASS line. No credentials or URLs printed.');}
 for(const ref of touched){
  try{await provider.remove(ref);await assert.rejects(provider.head(ref),{code:'OBJECT_NOT_FOUND'});console.log('PASS: '+ref.category+' cleanup verified');}
  catch{failed=true;console.error('CLEANUP REQUIRED: '+ref.category+'/'+ref.key);}
 }
 provider.close();
 if(failed)process.exitCode=1;
 else console.log('SDK smoke passed; all temporary objects removed.');
}
main().catch(()=>{console.error('SDK smoke could not start. Verify pinned dependencies and server/.env.');process.exitCode=1;});
