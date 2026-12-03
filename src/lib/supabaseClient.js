import { createClient } from '@supabase/supabase-js';
import { loadSupabaseConfig } from './supabaseConfig.js';

const { url, publishableKey } = loadSupabaseConfig(import.meta.env);

export const supabase = createClient(url, publishableKey);
