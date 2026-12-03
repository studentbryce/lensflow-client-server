// Keep browser development isolated from the original LensFlow V1 project.
const expectedUrl = 'https://dlkgkjhshybzhydfarhg.supabase.co';

export function loadSupabaseConfig(env) {
    const url = env.VITE_SUPABASE_URL;
    const publishableKey = env.VITE_SUPABASE_PUBLISHABLE_KEY;
    if (url !== expectedUrl) {
        throw new Error('VITE_SUPABASE_URL must target LensFlow_V2.');
    }
    if (typeof publishableKey !== 'string' || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey) || publishableKey.trim() !== publishableKey) {
        throw new Error('A valid VITE_SUPABASE_PUBLISHABLE_KEY is required.');
    }
    return Object.freeze({ url, publishableKey });
}
