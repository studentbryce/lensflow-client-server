import { supabaseAuth } from '../config/supabaseAuth.js';
import { createUserSupabaseClient } from '../config/supabaseUser.js';
import { createRequireAuth } from './applicationSessionAuth.js';

// Both checks use the same incoming bearer token, never a privileged key.
export const requireAuth = createRequireAuth({
    getUser: token => supabaseAuth.auth.getUser(token),
    checkSession: token => createUserSupabaseClient(token).rpc('is_application_session'),
});
