import { fail } from '../storage/storageContract.js';
const privateBucket='lensflow-v2-private-media';
const publicBucket='lensflow-v2-public-media';
export function loadStorageConfig(env=process.env){
  const provider=env.MEDIA_STORAGE_PROVIDER??'supabase';
  if(!['supabase','r2'].includes(provider))fail('INVALID_STORAGE_CONFIG','Unknown media storage provider.');
  return {provider};
}
export function loadR2Config(env=process.env){
  const account=env.R2_ACCOUNT_ID;
  const endpoint=env.R2_ENDPOINT;
  const accessKeyId=env.R2_ACCESS_KEY_ID;
  const secretAccessKey=env.R2_SECRET_ACCESS_KEY;
  if(!/^[a-f0-9]{32}$/.test(account??'')||endpoint!=='https://'+account+'.r2.cloudflarestorage.com'||
     env.R2_REGION!=='auto'||env.R2_PRIVATE_BUCKET!==privateBucket||env.R2_PUBLIC_BUCKET!==publicBucket||
     !/^[a-zA-Z0-9]{32}$/.test(accessKeyId??'')||! /^[a-zA-Z0-9]{64}$/.test(secretAccessKey??''))
    fail('INVALID_STORAGE_CONFIG','Invalid LensFlow V2 R2 configuration. Check server/.env.');
  return {endpoint,region:'auto',privateBucket,publicBucket,credentials:{accessKeyId,secretAccessKey}};
}
