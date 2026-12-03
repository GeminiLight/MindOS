// The cookie contract is shared with the Product Server (client-safe core module).
export {
  WEB_SESSION_COOKIE_NAME,
  WEB_SESSION_MAX_AGE_SECONDS,
  resolveWebSessionSecret,
} from '@geminilight/mindos/foundation/security/web-session-cookie';

export type LoginMode = 'login' | 'reauth';

export function sanitizeLoginRedirect(rawRedirect: string | null | undefined): string {
  if (!rawRedirect) return '/';
  return rawRedirect.startsWith('/') && !rawRedirect.startsWith('//')
    ? rawRedirect
    : '/';
}

export function buildLoginRedirectTarget(pathname: string, search = ''): string | null {
  const normalizedPathname = pathname || '/';
  const normalizedSearch = search
    ? (search.startsWith('?') ? search : `?${search}`)
    : '';
  const target = `${normalizedPathname}${normalizedSearch}`;
  return target === '/' ? null : target;
}

export function resolveLoginMode(
  reason: string | null | undefined,
  hadPreviousBrowserSession: boolean,
): LoginMode {
  return reason === 'expired' || hadPreviousBrowserSession ? 'reauth' : 'login';
}
