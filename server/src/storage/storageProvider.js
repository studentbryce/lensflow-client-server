import {loadStorageConfig} from '../config/storageConfig.js';
import {createSupabaseAdapter} from './supabaseStorage.js';
import {openR2Storage} from './r2Storage.js';
// Existing routes remain unchanged until migrated. No automatic fallback
// on a provider failure, and no provider selection from HTTP input.
export async function createStorageProvider({db,env=process.env}={}){
  const {provider}=loadStorageConfig(env);
  return provider==='r2'?openR2Storage(env):createSupabaseAdapter(db);
}
