// V2 development must never target the V1 database.
const expectedUrl = 'https://dlkgkjhshybzhydfarhg.supabase.co';

export function loadSupabaseConfig(env = process.env) {
    const url = env.SUPABASE_URL;
    const publishableKey = env.SUPABASE_PUBLISHABLE_KEY;
    if (url !== expectedUrl) {
        throw new Error('SUPABASE_URL must target LensFlow_V2.');
    }
    if (typeof publishableKey !== 'string' || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey) || publishableKey.trim() !== publishableKey) {
        throw new Error('A valid SUPABASE_PUBLISHABLE_KEY is required.');
    }
    return Object.freeze({ url, publishableKey });
}
