// Scheduled-only V2 adapter. No HTTP fetch handler or public routes.
// Online cleanup permits only lifecycle-approved staging/immutable versions.
import pg from 'pg';
import {createReconciliationRepository,runStorageReconciliation} from '../src/storage/storageReconciliationWorker.js';

const expectedRole='lensflow_v2_reconciliation_worker';
const probeKey='__lensflow_reconciliation_diagnostic__/read-only-probe';
const expectedTenant='c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc';

// No claim, finish, mutation or object deletion is possible in diagnostic mode.
export async function checkReconciliationConnectivity(client,env){
 const result=await client.query(`select current_user::text as role, current_database()::text as database,
  has_function_privilege(current_user,'subscriptions.claim_storage_reconciliation(uuid,text)','EXECUTE') as can_claim,
  has_function_privilege(current_user,'subscriptions.finish_storage_reconciliation(uuid,text,uuid,uuid,text,text)','EXECUTE') as can_finish,
  has_function_privilege(current_user,'subscriptions.storage_reconciliation_status(uuid,text)','EXECUTE') as can_status`);
 const row=result.rows?.[0];
 if(row?.role!==expectedRole||row.database!=='postgres'||row.can_claim!==true||row.can_finish!==true||row.can_status!==true)throw Error('DIAGNOSTIC_DATABASE_MISMATCH');
 await Promise.all([env.PRIVATE_MEDIA.head(probeKey),env.PUBLIC_MEDIA.head(probeKey)]);
 return {database:'ok',role:'ok',private_media:'ok',public_media:'ok',cleanup_enabled:false};
}
export function createScheduledHandler({createClient=options=>new pg.Client(options),log=value=>console.log(JSON.stringify(value))}={}){
 return async function scheduled(_controller,env){
  const enabled=env.RECONCILIATION_ENABLED==='true';
  const diagnostic=env.RECONCILIATION_DIAGNOSTIC==='true';
  if(!enabled&&!diagnostic)return;
  if(enabled&&diagnostic)throw Error('CONFLICTING_RECONCILIATION_MODES');
  if(env.RECONCILIATION_MODE!=='online'||env.RECONCILIATION_NO_SHARED_MEDIA_CACHE!=='true'||env.RECONCILIATION_PHOTOGRAPHER_ID!==expectedTenant)throw Error('ONLINE_SCOPE_REQUIRED');
  let client,failure;
  try{
   client=createClient({connectionString:env.RECONCILIATION_DB.connectionString,connectionTimeoutMillis:5000,query_timeout:10000});
   await client.connect();
   if(diagnostic){
    log({reconciliation_diagnostic:await checkReconciliationConnectivity(client,env)});
   }else{
    const repository=createReconciliationRepository((sql,args)=>client.query(sql,args),{mode:'online'});
    const bucket=o=>o.bucket==='lensflow-v2-public-media'?env.PUBLIC_MEDIA:env.PRIVATE_MEDIA;
    const provider={head:o=>bucket(o).head(o.key),remove:o=>bucket(o).delete(o.key)};
    const result=await runStorageReconciliation({repository,provider,photographerId:expectedTenant,mode:'online'});
    log({reconciliation:result});
    if(result.retry||result.uncertain)throw Error('RECONCILIATION_RETRY_REQUIRED');
   }
  }catch(error){
   // Never log raw provider, driver errors, SQL arguments or credentials.
   const code=['DIAGNOSTIC_DATABASE_MISMATCH','RECONCILIATION_RETRY_REQUIRED'].includes(error?.message)?error.message:diagnostic?'RECONCILIATION_DIAGNOSTIC_FAILED':'RECONCILIATION_RUN_FAILED';
   log({reconciliation_error:code});
   // Intentionally omit the raw cause: the platform may serialize it in logs.
   failure=new Error(code);
  }finally{
   if(client){
    try{await client.end();}catch{
     log({reconciliation_error:'DATABASE_CONNECTION_CLOSE_FAILED'});
     // Keep the primary failure if the close operation also fails.
     failure??=new Error('DATABASE_CONNECTION_CLOSE_FAILED');
    }
   }
  }
  if(failure)throw failure;
 };
}
export default {scheduled:createScheduledHandler()};
