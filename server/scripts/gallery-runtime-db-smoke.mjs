import {openGalleryRuntimeDiagnosticPool} from '../src/config/galleryRuntimeDb.js';
const role='lensflow_v2_gallery_runtime';
const missing='00000000-0000-0000-0000-000000000000';
const safeCodes=new Set(['GALLERY_DB_SMOKE_DISABLED','INVALID_STORAGE_CONFIG','ENOENT','ERR_MODULE_NOT_FOUND','ENOTFOUND','EAI_AGAIN','ECONNREFUSED','ECONNRESET','ETIMEDOUT','28P01','28000','42501','3D000','08001','08006','57P03','XX000','CERT_HAS_EXPIRED','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','ERR_TLS_CERT_ALTNAME_INVALID','CHECK_FAILED']);
function check(value){if(!value)throw Object.assign(new Error('Check failed.'),{code:'CHECK_FAILED'});}
let pool,client,stage='configuration and TLS connection';
try{
  pool=await openGalleryRuntimeDiagnosticPool();
  client=await pool.connect();
  const identity=(await client.query('select current_user as runtime_user, session_user as login_user, current_database() as db')).rows[0];
  check(identity.runtime_user===role&&identity.login_user===role&&identity.db==='postgres');
  console.log('PASS: certificate-verified TLS connection and dedicated runtime identity');
  stage='restricted gallery interface';
  const access=(await client.query(`select has_function_privilege(current_user,'subscriptions.gallery_photo_runtime(uuid,uuid,text,jsonb)','EXECUTE') as allowed,
    has_table_privilege(current_user,'subscriptions.upload_reservations','SELECT,INSERT,UPDATE,DELETE') as reservations,
    has_table_privilege(current_user,'subscriptions.storage_objects','SELECT,INSERT,UPDATE,DELETE') as objects,
    has_table_privilege(current_user,'public.media','SELECT,INSERT,UPDATE,DELETE') as media,
    has_table_privilege(current_user,'public.galleries','SELECT,INSERT,UPDATE,DELETE') as galleries`)).rows[0];
  check(access.allowed===true&&[access.reservations,access.objects,access.media,access.galleries].every(v=>v===false));
  console.log('PASS: runtime function permitted; direct gallery, media and registry access denied');
  stage='read-only runtime invocation';
  await client.query('begin read only');
  let rejected=false;
  try{
    await client.query('select subscriptions.gallery_photo_runtime($1::uuid,$2::uuid,$3::text,$4::jsonb)',[missing,missing,'get',JSON.stringify({reservationId:missing})]);
  }catch(error){if(error?.code==='P0001'&&error.message==='GALLERY_NOT_FOUND')rejected=true;else throw error;}
  finally{await client.query('rollback');}
  check(rejected);
  console.log('PASS: private runtime function executed and rejected nonexistent gallery');
  console.log('Gallery database connection verified; R2 uploads remain disabled.');
}catch(error){
  console.error('FAIL: '+stage+' — '+(safeCodes.has(error?.code)?error.code:'CONNECTION_OR_QUERY_ERROR'));
  process.exitCode=1;
}finally{
  client?.release();
  if(pool)await pool.end();
}
