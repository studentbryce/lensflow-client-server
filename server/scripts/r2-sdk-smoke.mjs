import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openR2Storage} from '../src/storage/r2Storage.js';
import {objectRef,StorageError} from '../src/storage/storageContract.js';
function diagnostic(error){
 if(error instanceof StorageError)return error.code;
 if(error?.code==='ERR_ASSERTION')return 'ASSERTION_FAILED';
 if(error?.name==='TimeoutError')return 'TIMEOUT';
 return 'UNEXPECTED_ERROR';
}
async function main(){
 if(process.env.LENSFLOW_ENABLE_R2_SMOKE!=='1'||process.env.MEDIA_STORAGE_PROVIDER!=='supabase')throw new Error('Enable the opt-in smoke test and keep Supabase active.');
 const provider=await openR2Storage();
 const key='lensflow-v2-sdk-smoke/'+randomUUID()+'.txt';
 const source={category:'gallery',key},target={category:'portfolio',key},staging={category:'staging',key:key.replace('.txt','-staged.txt')};
 const payload=Buffer.from('LensFlow V2 SDK smoke '+randomUUID());
 // Validate all synthetic keys before any write or cleanup is attempted.
 for(const ref of [source,target,staging])objectRef(ref);
 const touched=[];
 let stage='upload and metadata';
 let failed=false;
 try{
  touched.push(source);
  const info=await provider.put(source,payload,{type:'text/plain'});
  assert.equal(info.size,payload.length);assert.ok(info.etag);
  console.log('PASS: SDK upload and verified metadata');
  stage='read-back';
  const object=await provider.read(source,{ifMatch:info.etag});
  assert.deepEqual(Buffer.from(await object.body.transformToByteArray()),payload);
  console.log('PASS: SDK read-back');
  stage='presigned read';
  const signed=await provider.signRead(source,{expiresIn:60});
  const response=await fetch(signed.url,{signal:AbortSignal.timeout(15000)});
  if(response.status!==200)throw new StorageError('HTTP_'+response.status,'Presigned read failed.');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),payload);
  console.log('PASS: SDK presigned read');
  stage='conditional cross-bucket copy';
  touched.push(target);
  const copy=await provider.copy(source,target,{sourceEtag:info.etag});
  assert.equal(copy.size,payload.length);
  const copied=await provider.read(target);
  assert.deepEqual(Buffer.from(await copied.body.transformToByteArray()),payload);
  console.log('PASS: SDK conditional cross-bucket copy');
  stage='presigned staged upload';
  touched.push(staging);
  const upload=await provider.signUpload(staging,{type:'text/plain',size:payload.length,expiresIn:120});
  const sent=await fetch(upload.url,{method:upload.method,headers:upload.headers,body:payload,signal:AbortSignal.timeout(15000)});
  if(sent.status!==200)throw new StorageError('HTTP_'+sent.status,'Presigned upload failed.');
  const staged=await provider.read(staging);
  assert.deepEqual(Buffer.from(await staged.body.transformToByteArray()),payload);
  console.log('PASS: SDK presigned staged upload');
  stage='signed length mismatch rejection';
  const mismatch=await fetch(upload.url,{method:upload.method,headers:upload.headers,body:Buffer.concat([payload,Buffer.from('x')]),signal:AbortSignal.timeout(15000)});
  if(![400,403].includes(mismatch.status))throw new StorageError('HTTP_'+mismatch.status,'Unexpected mismatch response.');
  const afterMismatch=await provider.read(staging);
  assert.deepEqual(Buffer.from(await afterMismatch.body.transformToByteArray()),payload);
  console.log('PASS: SDK signed upload length mismatch denied');
 }catch(error){failed=true;console.error('FAIL: SDK '+stage+' — '+diagnostic(error));}
 for(const ref of touched){
  try{await provider.remove(ref);await assert.rejects(provider.head(ref),{code:'OBJECT_NOT_FOUND'});console.log('PASS: '+ref.category+' cleanup verified');}
  catch(error){failed=true;console.error('CLEANUP REQUIRED: '+ref.category+'/'+ref.key+' — '+diagnostic(error));}
 }
 provider.close();
 if(failed)process.exitCode=1;
 else console.log('SDK smoke passed; all temporary objects removed.');
}
main().catch(error=>{console.error('SDK smoke could not start: '+diagnostic(error));process.exitCode=1;});
