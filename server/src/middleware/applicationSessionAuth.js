// Dependency-injected middleware for deterministic authorization tests.
const denied = (res, status, code, message) => res.status(status).json({
    success: false, error: { code, message },
});
const unauthorized = res => denied(res, 401, 'UNAUTHORIZED', 'Your session is invalid or has expired.');
const unavailable = res => denied(res, 503, 'AUTH_SERVICE_UNAVAILABLE', 'Authentication is temporarily unavailable. Please try again.');
export function createRequireAuth({ getUser, checkSession }) {
    return async function requireAuth(req, res, next) {
        const match = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '');
        if (!match) return denied(res, 401, 'UNAUTHORIZED', 'A valid Bearer token is required.');
        const token = match[1];
        let user;
        try {
            const result = await getUser(token);
            if (result?.error) {
                return [400, 401, 403].includes(result.error.status) ? unauthorized(res) : unavailable(res);
            }
            user = result?.data?.user;
            if (!user?.id) return unauthorized(res);
            const session = await checkSession(token);
            if (session?.error) {
                return session.status === 401 ? unauthorized(res) : unavailable(res);
            }
            if (session?.data === false) {
                return denied(res, 403, 'APPLICATION_SESSION_REQUIRED', 'Sign in with your password to access LensFlow.');
            }
            if (session?.data !== true) return unavailable(res);
        } catch {
            return unavailable(res);
        }
        req.user = user;
        req.accessToken = token;
        return next();
    };
}
