import { supabase } from '../lib/supabaseClient';
import { quotaMessage } from '../lib/subscriptionPresentation.js';

/**
 * Shared React-to-Express client. The access token comes from Supabase Auth,
 * but application data will be retrieved through Express REST endpoints.
 */
export async function apiFetch(path, options = {}) {
    if (!path.startsWith('/api/')) {
        throw new Error('API paths must begin with /api/');
    }

    const { accessToken, ...requestOptions } = options;
    let token = accessToken;
    if (!token) {
        const { data: { session }, error: sessionError } = await supabase.auth.getSession();
        if (sessionError || !session?.access_token) {
            const error = new Error('Please sign in to continue.');
            error.status = 401;
            throw error;
        }
        token = session.access_token;
    }

    const headers = new Headers(requestOptions.headers ?? {});
    headers.set('Authorization', `Bearer ${token}`);

    if (options.body != null && !(options.body instanceof FormData) &&
        !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
    }

    const response = await fetch(path, { ...requestOptions, headers });
    const result = await response.json().catch(() => null);

    if (!response.ok) {
        const error = new Error(result?.error?.message ?? `API request failed (${response.status}).`);
        error.status = response.status;
        error.code = result?.error?.code;
        if (error.code === 'SUBSCRIPTION_QUOTA_EXCEEDED') {
            error.resource = result?.error?.resource;
            error.message = quotaMessage(error.resource);
        }
        throw error;
    }

    return result;
}

export function apiGetMe() {
    return apiFetch('/api/auth/me');
}
