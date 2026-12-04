import {readFile} from 'node:fs/promises';
import {fail} from '../storage/storageContract.js';
let poolPromise;
export function r2GalleryUploadsEnabled(env=process.env){return env.ENABLE_R2_GALLERY_UPLOADS==='true';}
async function createPool(env){
  const host=env.GALLERY_DB_HOST??'';
  const direct=host==='db.dlkgkjhshybzhydfarhg.supabase.co';
  const pooled=/^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(host);
  const port=Number(env.GALLERY_DB_PORT);
  const user=direct?'lensflow_v2_gallery_runtime':'lensflow_v2_gallery_runtime.dlkgkjhshybzhydfarhg';
  if((!direct&&!pooled)||(![5432,6543].includes(port))||(direct&&port!==5432)||
     env.GALLERY_DB_USER!==user||!env.GALLERY_DB_PASSWORD||!env.GALLERY_DB_CA_FILE)
    fail('INVALID_STORAGE_CONFIG','Gallery runtime database connection is not configured.');
  const ca=await readFile(env.GALLERY_DB_CA_FILE,'utf8');
  const {Pool}=await import('pg');
  const pool=new Pool({host,port,user,password:env.GALLERY_DB_PASSWORD,database:'postgres',
    ssl:{ca,rejectUnauthorized:true},max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:10000,
    application_name:'lensflow-v2-gallery-runtime'});
  // Prevent an idle socket error from terminating Express; never log raw credentials.
  pool.on('error',()=>{});
  return pool;
}
export async function queryGalleryRuntime(sql,values){
  if(!r2GalleryUploadsEnabled())fail('R2_UPLOADS_DISABLED','R2 gallery uploads are disabled.');
  if(!poolPromise)poolPromise=createPool(process.env).catch(error=>{poolPromise=undefined;throw error;});
  return (await poolPromise).query(sql,values);
}
