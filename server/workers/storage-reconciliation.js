// Cloudflare scheduled adapter. Not deployed; do not add a cron trigger
// until online writer fencing and production cache withdrawal are implemented.
// Dedicated worker role + uncached Hyperdrive binding; no public fetch handler.
import pg from 'pg';
import {createReconciliationRepository,runStorageReconciliation} from '../src/storage/storageReconciliationWorker.js';
export default {
 async scheduled(_controller,env){
  if(env.RECONCILIATION_ENABLED!=='true')return;
  if(env.RECONCILIATION_MAINTENANCE_SCOPE!=='true')throw Error('MAINTENANCE_REQUIRED');
  const client=new pg.Client({connectionString:env.RECONCILIATION_DB.connectionString,connectionTimeoutMillis:5000,query_timeout:10000});
  try{
   await client.connect();
   const repository=createReconciliationRepository((sql,args)=>client.query(sql,args));
   const bucket=o=>o.bucket==='lensflow-v2-public-media'?env.PUBLIC_MEDIA:env.PRIVATE_MEDIA;
   const provider={head:o=>bucket(o).head(o.key),remove:o=>bucket(o).delete(o.key)};
   const result=await runStorageReconciliation({repository,provider,photographerId:env.RECONCILIATION_PHOTOGRAPHER_ID});
   console.log(JSON.stringify({reconciliation:result}));
   if(result.retry||result.uncertain)throw Error('RECONCILIATION_RETRY_REQUIRED');
  }finally{await client.end();}
 }
};
