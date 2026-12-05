import { objectRef,expiry,contentType,byteCount,uploadBody,metadata,safeCall,fail } from './storageContract.js';
import { loadR2Config } from '../config/storageConfig.js';

// SDK injection keeps unit tests independent of network and credentials.
export function createR2Adapter({client,commands,sign,config}){
  const {privateBucket,publicBucket}=config;
  const bucket=category=>['gallery','staging','draft'].includes(category)?privateBucket:publicBucket;
  const params=ref=>{const {category,key}=objectRef(ref);return {Bucket:bucket(category),Key:key};};
  const send=(name,input)=>safeCall(()=>client.send(new commands[name](input)));
  async function head(ref){
    const r=await send('HeadObjectCommand',params(ref));
    return metadata(r.ContentLength,r.ContentType,r.ETag);
  }
  return Object.freeze({
    provider:'r2',
    head,
    async read(ref,{ifMatch}={}){
      const r=await send('GetObjectCommand',{...params(ref),...(ifMatch?{IfMatch:ifMatch}:{})});
      if(!r.Body)fail('STORAGE_UNAVAILABLE','Storage response has no body.');
      return {body:r.Body,...metadata(r.ContentLength,r.ContentType,r.ETag)};
    },
    async put(ref,body,{type}={}){
      uploadBody(body,type);
      await send('PutObjectCommand',{...params(ref),Body:body,ContentType:type,ContentLength:body.byteLength,IfNoneMatch:'*'});
      const stored=await head(ref);
      if(stored.size!==body.byteLength||stored.contentType!==type)fail('UNVERIFIED_METADATA','Stored object metadata does not match the upload.');
      return stored;
    },
    async remove(ref){await send('DeleteObjectCommand',params(ref));},
    async copy(source,target,{sourceEtag}={}){
      const from=params(source),to=params(target);
      if(!sourceEtag||typeof sourceEtag!=='string'||sourceEtag.length>128||/[\r\n]/.test(sourceEtag))
        fail('INVALID_COPY','Verified source ETag is required.');
      if(from.Bucket===to.Bucket&&from.Key===to.Key)fail('INVALID_COPY','Source and destination must differ.');
      // Destination must be a new, exclusively allocated key; CopyObject
      // does not provide destination create-only semantics in this contract.
      const encoded=from.Bucket+'/'+from.Key.split('/').map(encodeURIComponent).join('/');
      await send('CopyObjectCommand',{...to,CopySource:encoded,CopySourceIfMatch:sourceEtag});
      return head(target);
    },
    async signRead(ref,{expiresIn=60}={}){
      const input=params(ref);expiry(expiresIn);
      const url=await safeCall(()=>sign(client,new commands.GetObjectCommand(input),{expiresIn}));
      return {method:'GET',url,headers:{},expiresIn};
    },
    async signUpload(ref,{type,size,expiresIn=120}={}){
      const checked=objectRef(ref);
      if(checked.category!=='staging')fail('INVALID_UPLOAD_TARGET','Direct uploads must use private staging.');
      contentType(type);byteCount(size);expiry(expiresIn);
      const input={...params(checked),ContentType:type,ContentLength:size};
      const url=await safeCall(()=>sign(client,new commands.PutObjectCommand(input),{
        expiresIn,signableHeaders:new Set(['content-type','content-length'])
      }));
      // Browser sets Content-Length automatically. It must not be manually set
      // by frontend code. Actual size enforcement must be verified with R2.
      const signedHeaders=new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';')??[];
      if(!signedHeaders.includes('content-type')||!signedHeaders.includes('content-length'))
        fail('STORAGE_SIGNING_FAILED','Required upload constraints were not signed.');
      return {method:'PUT',url,headers:{'Content-Type':type},size,expiresIn};
    },
    close(){client.destroy?.();}
  });
}
export async function openR2Storage(env=process.env){
  const config=loadR2Config(env);
  const sdk=await import('@aws-sdk/client-s3');
  const {getSignedUrl}=await import('@aws-sdk/s3-request-presigner');
  const client=new sdk.S3Client({
    endpoint:config.endpoint,region:config.region,credentials:config.credentials,
    forcePathStyle:true,requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED',
    // Never retry an ambiguous provider write automatically. A committed
    // immutable object must have one acknowledged write attempt. Failed or
    // ambiguous requests remain in the existing reconciliation lifecycle.
    maxAttempts:1
  });
  return createR2Adapter({client,commands:sdk,sign:getSignedUrl,config});
}
