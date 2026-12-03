import { createClient } from '@supabase/supabase-js';

import { loadSupabaseConfig } from './supabaseConfig.js';

const { url, publishableKey } = loadSupabaseConfig();

/** Public reads run as anon, with no user JWT and NEVER a service-role key. */
export function createPublicSupabaseClient() {
  return createClient(url, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}
