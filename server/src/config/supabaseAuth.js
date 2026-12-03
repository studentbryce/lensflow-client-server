import { createClient } from '@supabase/supabase-js';

import { loadSupabaseConfig } from './supabaseConfig.js';

const { url: supabaseUrl, publishableKey } = loadSupabaseConfig();

// Used only to verify user access tokens with Supabase Auth.
// Never use a service-role key for normal authenticated requests.
export const supabaseAuth = createClient(supabaseUrl, publishableKey, {
    auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
    },
});
