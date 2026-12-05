// Bounded cleanup engine shared by the local operator runner and future cron adapter.
// No public endpoint, no bucket listing/deletion by prefix, no browser input.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const kinds=['website_stage','gallery_stage','preview','publication','draft'];
const errors=new Set(['PROVIDER_UNAVAILABLE','OBJECT_METADATA_MISMATCH','DELETE_UNVERIFIED','INVALID_JOB','DEADLINE_REACHED','COMPLETION_UNCERTAIN']);
const privateBucket='lensflow-v2-private-media',publicBucket='lensflow-v2-public-media';
const fail=code=>{throw new Error(code);};
const etag=value=>typeof value==='string'?value.replace(/^"|"$/g,''):null;
function validate(job,pid,mode){
 if(!job||job.photographer_id!==pid||!UUID.test(job.target_id)||!UUID.test(job.token)||!kinds.includes(job.kind)||!Number.isFinite(Date.parse(job.lease_until))||
 !Array.isArray(job.objects)||job.objects.length<1||job.objects.length>3||new Set(job.objects.map(o=>o?.key)).size!==job.objects.length)fail('INVALID_JOB');
 if(job.kind!=='gallery_stage'&&job.objects.length!==1)fail('INVALID_JOB');
 if(mode==='online'){
  const stage=['website_stage','gallery_stage'].includes(job.kind);
  if(stage){
   // The database may return only an expired, fenced staging allocation or
   // its terminal tombstone. A final original/preview key is never permitted.
   const key=pid+'/staging/'+(job.kind==='website_stage'?'website/':'')+job.target_id;
   if(typeof job.stage_recheck!=='boolean'||job.objects.length!==1||job.objects[0]?.key!==key||job.objects[0]?.size!==null||job.objects[0]?.etag!==null)fail('INVALID_JOB');
  }else if(!['publication','draft'].includes(job.kind)||job.objects.some(o=>o?.size==null||o?.etag==null))fail('INVALID_JOB');
 }
 for(const obj of job.objects){
  if(!obj||obj.bucket!==(job.kind==='publication'?publicBucket:privateBucket)||typeof obj.key!=='string'||obj.key.length>900||
    !obj.key.startsWith(pid+'/')||!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(obj.key)||obj.key.split('/').some(p=>!p||p==='.'||p==='..'))fail('INVALID_JOB');
  if(job.kind==='website_stage'&&obj.key!==pid+'/staging/website/'+job.target_id)fail('INVALID_JOB');
  if(job.kind==='publication'&&(!obj.key.startsWith(pid+'/published/')||!obj.key.endsWith('/'+job.target_id+'.webp')))fail('INVALID_JOB');
  if(job.kind==='draft'&&(!obj.key.startsWith(pid+'/drafts/')||!obj.key.endsWith('/'+job.target_id+'.webp')))fail('INVALID_JOB');
  if((obj.size==null)!==(obj.etag==null)||obj.size!=null&&(!Number.isSafeInteger(obj.size)||obj.size<0||!etag(obj.etag)))fail('INVALID_JOB');
 }
}
export function createReconciliationRepository(query,{mode='maintenance'}={}){
 if(!['maintenance','online'].includes(mode))fail('INVALID_JOB');
 async function call(sql,args){const r=await query(sql,args);if(!r?.rows?.length)fail('INVALID_JOB');return r.rows[0].result;}
 return {claim:pid=>call('select subscriptions.claim_storage_reconciliation($1::uuid,$2::text) as result',[pid,mode]),
 finish:(pid,job,error=null)=>call('select subscriptions.finish_storage_reconciliation($1::uuid,$2::text,$3::uuid,$4::uuid,$5::text,$6::text) as result',[pid,job.kind,job.target_id,job.token,error,mode]),
 status:pid=>call('select subscriptions.storage_reconciliation_status($1::uuid,$2::text) as result',[pid,mode])};
}
export async function runStorageReconciliation({repository,provider,photographerId,mode='maintenance',maxJobs=20,maxRunMs=60000,now=Date.now}){
 if(!['maintenance','online'].includes(mode)||!UUID.test(photographerId)||!Number.isInteger(maxJobs)||maxJobs<1||maxJobs>20||!Number.isInteger(maxRunMs)||maxRunMs<1||maxRunMs>60000)fail('INVALID_JOB');
 const deadline=now()+maxRunMs;
 const result={claimed:0,completed:0,retry:0,uncertain:0};
 for(let i=0;i<maxJobs&&now()<deadline;i++){
  const job=await repository.claim(photographerId);
  if(job===null)break;
  result.claimed++;
  let error=null;
  const checkTime=()=>{if(now()>=Math.min(deadline,Date.parse(job.lease_until)-5000))fail('DEADLINE_REACHED');};
  try{
   validate(job,photographerId,mode);
   // All keys are immutable lifecycle allocations. A missing object is a
   // valid retry outcome. A metadata conflict never triggers deletion.
   for(const obj of job.objects){
    checkTime();
    const before=await provider.head(obj);
    if(before!==null){
     if(obj.size!=null&&(before.size!==obj.size||etag(before.etag)!==etag(obj.etag)))fail('OBJECT_METADATA_MISMATCH');
     checkTime();await provider.remove(obj);
    }
    checkTime();if(await provider.head(obj)!==null)fail('DELETE_UNVERIFIED');
   }
  }catch(e){error=errors.has(e?.message)?e.message:'PROVIDER_UNAVAILABLE';}
  try{
   const done=await repository.finish(photographerId,job,error);
   if(error&&done?.state==='retry')result.retry++;
   else if(!error&&done?.state==='completed')result.completed++;
   else result.uncertain++;
  }catch{result.uncertain++;}
  // If finalization is ambiguous, do not claim more work; the lease and
  // existing allocation survive for idempotent retry.
  if(result.uncertain)break;
 }
 return result;
}
