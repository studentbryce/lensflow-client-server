import {createHash} from 'node:crypto';
import {fail,objectRef} from './storageContract.js';
import {boundedPhotoBytes} from './galleryPhotoUploadService.js';
import {PUBLIC_MEDIA_SLOTS} from './publicMediaDraftService.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId=v=>typeof v==='string'&&UUID.test(v);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function checkedPublication(row,pid,id){
  if(!validId(pid)||!validId(id)||row?.publication_id!==id||row.photographer_id!==pid||!validId(row.asset_id)||!validId(row.entity_id)||!Object.hasOwn(PUBLIC_MEDIA_SLOTS,row.slot))
    fail('PUBLICATION_NOT_FOUND','Publication unavailable.');
  const key=pid+'/published/'+row.slot+'/'+row.entity_id+'/'+id+'.webp';
  const size=Number(row.byte_size);
  if(row.public_key!==key||!Number.isSafeInteger(size)||size<1||size>5242880||!/^[0-9a-f]{64}$/.test(row.content_sha256))
    fail('INVALID_OBJECT_REF','Invalid publication allocation.');
  return {ref:objectRef({category:PUBLIC_MEDIA_SLOTS[row.slot].category,key}),size};
}
async function readVerified(storage,ref,size,etag,sha){
  if(typeof etag!=='string'||!etag)fail('UPLOAD_METADATA_MISMATCH','Missing provider verification.');
  const body=await boundedPhotoBytes(storage,ref,{size,type:'image/webp',etag});
  if(digest(body)!==sha)fail('UPLOAD_METADATA_MISMATCH','Publication content differs.');
  return body;
}
// Internal only. Authorization must bind the authenticated tenant, asset and
// exact business target. Repository is the owner-only transactional contract.
// Both R2 buckets remain nonpublic until delivery integration is complete.
export async function publishPublicMedia({repository,storage,photographerId,assetId,entityId,operationKey,expectedPublicationId=null,confirm=false,authorize}){
  if(confirm!==true)fail('PUBLICATION_CONFIRMATION_REQUIRED','Explicit approval is required.');
  if(storage?.provider!=='r2'||![photographerId,assetId,entityId,operationKey].every(validId)||(expectedPublicationId!==null&&!validId(expectedPublicationId))||typeof authorize!=='function'||await authorize({photographerId,assetId,entityId})!==true)
    fail('PUBLICATION_NOT_FOUND','Publication unavailable.');
  const result=await repository.begin({photographerId,assetId,entityId,operationKey,expectedPublicationId,confirm:true});
  const row=result?.publication;
  const {ref,size}=checkedPublication(row,photographerId,row?.publication_id);
  if(row.asset_id!==assetId||row.entity_id!==entityId||row.operation_key!==operationKey||(row.replaces_id??null)!==expectedPublicationId)
    fail('PUBLICATION_STALE','Publication allocation mismatch.');
  if(result.claimed===false&&row.state==='live')return {publicationId:row.publication_id,state:'live',retiringPublicationId:row.replaces_id??null};
  if(result.claimed!==true||row.state!=='writing')fail('PUBLICATION_RECONCILIATION_REQUIRED','Publication needs reconciliation.');
  const expectedDraft=photographerId+'/drafts/'+row.slot+'/'+assetId+'.webp';
  if(result.draft_key!==expectedDraft)fail('INVALID_OBJECT_REF','Invalid source draft.');
  const source=objectRef({category:'draft',key:expectedDraft});
  // Publish only the already normalized, registered draft. No original
  // gallery file or caller-supplied URL can enter this operation.
  const bytes=await readVerified(storage,source,size,result.draft_etag,row.content_sha256);
  const saved=await storage.put(ref,bytes,{type:'image/webp'});
  if(saved?.size!==size||saved.contentType!=='image/webp')fail('UPLOAD_METADATA_MISMATCH','Publication metadata differs.');
  await readVerified(storage,ref,size,saved.etag,row.content_sha256);
  const committed=await repository.commit({photographerId,publicationId:row.publication_id,size,sha256:row.content_sha256,etag:saved.etag});
  const checked=checkedPublication(committed,photographerId,row.publication_id);
  if(committed.state!=='live'||checked.ref.key!==ref.key||checked.size!==size||committed.content_sha256!==row.content_sha256||committed.asset_id!==assetId||committed.entity_id!==entityId||(committed.replaces_id??null)!==expectedPublicationId)
    fail('PUBLICATION_RECONCILIATION_REQUIRED','Publication registration requires reconciliation.');
  // Retirement is deliberately separate: no old object deleted before commit.
  return {publicationId:committed.publication_id,state:'live',retiringPublicationId:expectedPublicationId};
}
export async function withdrawPublicMedia({repository,photographerId,publicationId,confirm=false,authorize}){
  if(confirm!==true)fail('PUBLICATION_CONFIRMATION_REQUIRED','Explicit approval is required.');
  if(!validId(photographerId)||!validId(publicationId)||typeof authorize!=='function'||await authorize({photographerId,publicationId})!==true)
    fail('PUBLICATION_NOT_FOUND','Publication unavailable.');
  const row=await repository.withdraw({photographerId,publicationId,confirm:true});
  checkedPublication(row,photographerId,publicationId);
  if(!['retiring','deleted'].includes(row.state))fail('PUBLICATION_RECONCILIATION_REQUIRED','Withdrawal incomplete.');
  return {publicationId,state:row.state};
}
// Offline only. The trusted operator must drain all writers. Cache callback
// must verify withdrawal from the configured delivery surface, or explicitly
// establish that no public/cache delivery is configured. No default success.
export async function reconcilePublicMedia({repository,storage,photographerId,publicationId,apply=false,drained=false,verifyCacheWithdrawal}){
  if(storage?.provider!=='r2'||!validId(photographerId)||!validId(publicationId))fail('PUBLICATION_NOT_FOUND','Publication unavailable.');
  const call=async action=>{
    const row=await repository.cleanup({photographerId,publicationId,action});
    const checked=checkedPublication(row,photographerId,publicationId);
    return {row,...checked};
  };
  const inspected=await call('inspect');
  if(!apply||inspected.row.state==='deleted')return inspected.row;
  if(inspected.row.state==='live')fail('PUBLICATION_STILL_LIVE','Withdraw the live publication first.');
  if(!drained||typeof verifyCacheWithdrawal!=='function')fail('PUBLICATION_CLEANUP_UNVERIFIED','Drain writers and configure delivery withdrawal verification.');
  const pending=await call('begin');
  if(pending.ref.key!==inspected.ref.key||pending.ref.category!==inspected.ref.category||!['retiring','abandoning'].includes(pending.row.state))fail('PUBLICATION_CLEANUP_UNVERIFIED','Invalid cleanup allocation.');
  try{await storage.remove(pending.ref);}catch(error){if(error?.code!=='OBJECT_NOT_FOUND')throw error;}
  let absent=false;
  try{await storage.head(pending.ref);}catch(error){if(error?.code==='OBJECT_NOT_FOUND')absent=true;else throw error;}
  if(!absent)fail('STORAGE_DELETE_UNVERIFIED','Publication object removal could not be verified.');
  if(await verifyCacheWithdrawal(pending.ref)!==true)fail('PUBLICATION_CACHE_UNVERIFIED','Delivery withdrawal could not be verified.');
  const done=await call('complete');
  if(done.row.state!=='deleted'||done.ref.key!==pending.ref.key)fail('PUBLICATION_CLEANUP_UNVERIFIED','Cleanup not committed.');
  return done.row;
}
