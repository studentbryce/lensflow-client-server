// Internal infrastructure only. Callers must authorize tenant/entity access
// and reserve bytes before invoking mutations. Never expose this API as a route.
export const CATEGORIES=Object.freeze(['gallery','website','portfolio','service','staging','draft']);
export class StorageError extends Error {
  constructor(code,message){super(message);this.name='StorageError';this.code=code;}
}
export function fail(code,message){throw new StorageError(code,message);}
export function objectRef(ref){
  if(!ref||!CATEGORIES.includes(ref.category)||typeof ref.key!=='string'||ref.key.length>900||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref.key)||
    ref.key.split('/').some(part=>!part||part==='.'||part==='..'))
    fail('INVALID_OBJECT_REF','Invalid storage object reference.');
  return {category:ref.category,key:ref.key};
}
export function expiry(seconds=60){
  if(!Number.isInteger(seconds)||seconds<1||seconds>900)fail('INVALID_EXPIRY','URL expiry must be 1–900 seconds.');
  return seconds;
}
export function contentType(type){
  if(typeof type!=='string'||!['image/jpeg','image/png','image/webp','video/mp4','video/quicktime','video/webm','text/plain'].includes(type))
    fail('INVALID_CONTENT_TYPE','Unsupported object content type.');
  return type;
}
export function byteCount(n){
  if(!Number.isSafeInteger(n)||n<=0||n>524288000)fail('INVALID_OBJECT_SIZE','Object size must be between 1 byte and 500 MiB.');
  return n;
}
export function uploadBody(body,type){
  if(!Buffer.isBuffer(body)&&!(body instanceof Uint8Array))fail('INVALID_BODY','Expected a byte buffer.');
  byteCount(body.byteLength);contentType(type);return body;
}
export function metadata(size,type,etag){
  if(!Number.isSafeInteger(size)||size<0)fail('UNVERIFIED_METADATA','Provider did not return a valid object size.');
  return {size,contentType:typeof type==='string'?type:null,etag:typeof etag==='string'?etag:null};
}
export function providerError(error){
  if(error instanceof StorageError)return error;
  const status=Number(error?.$metadata?.httpStatusCode??error?.statusCode??error?.status);
  const name=error?.name;
  if(status===404||['NoSuchKey','NotFound'].includes(name))return new StorageError('OBJECT_NOT_FOUND','Storage object not found.');
  if(status===409||status===412||name==='PreconditionFailed')return new StorageError('OBJECT_CONFLICT','Storage object condition failed.');
  if(status===401||status===403)return new StorageError('STORAGE_DENIED','Storage operation denied.');
  return new StorageError('STORAGE_UNAVAILABLE','Storage operation failed.');
}
export async function safeCall(fn){try{return await fn();}catch(error){throw providerError(error);}}
