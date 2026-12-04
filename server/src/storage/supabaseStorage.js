import { objectRef,expiry,uploadBody,metadata,safeCall,fail } from './storageContract.js';
const buckets={gallery:'client-media',website:'photographer-website-media',portfolio:'portfolio-media',service:'service-media'};
export function createSupabaseAdapter(db){
  if(!db?.storage?.from)fail('INVALID_STORAGE_CONFIG','A session-bound Supabase client is required.');
  const target=ref=>{
    const {category,key}=objectRef(ref);
    if(!buckets[category])fail('UNSUPPORTED_STORAGE_OPERATION','Legacy storage has no staging bucket.');
    return {name:buckets[category],bucket:db.storage.from(buckets[category]),key};
  };
  async function call(fn){return safeCall(async()=>{const {data,error}=await fn();if(error)throw error;return data;});}
  async function head(ref){
    const t=target(ref);const r=await call(()=>t.bucket.info(t.key));
    return metadata(r?.size??r?.metadata?.size,r?.contentType??r?.mimetype??r?.metadata?.mimetype,r?.etag??r?.eTag??r?.metadata?.eTag);
  }
  return Object.freeze({
    provider:'supabase',head,
    async read(ref,{ifMatch}={}){
      if(ifMatch)fail('UNSUPPORTED_STORAGE_OPERATION','Legacy conditional reads are not supported by this adapter.');
      const t=target(ref);const body=await call(()=>t.bucket.download(t.key));
      if(!body)fail('STORAGE_UNAVAILABLE','Storage response has no body.');
      return {body,...metadata(body.size,body.type,null)};
    },
    async put(ref,body,{type}={}){
      uploadBody(body,type);const t=target(ref);
      await call(()=>t.bucket.upload(t.key,body,{contentType:type,upsert:false}));
      return head(ref);
    },
    async remove(ref){const t=target(ref);await call(()=>t.bucket.remove([t.key]));},
    async copy(){fail('UNSUPPORTED_STORAGE_OPERATION','Legacy conditional copy is not supported.');},
    async signRead(ref,{expiresIn=60}={}){
      expiry(expiresIn);const t=target(ref);const r=await call(()=>t.bucket.createSignedUrl(t.key,expiresIn));
      if(!r?.signedUrl)fail('STORAGE_SIGNING_FAILED','Storage signing failed.');
      return {method:'GET',url:r.signedUrl,headers:{},expiresIn};
    },
    async signUpload(){fail('UNSUPPORTED_STORAGE_OPERATION','Legacy signed uploads do not provide this reservation contract.');},
    close(){}
  });
}
