import {
  AuthRateLimiter,
  clientIpFromHeaders,
  isAllowedCorsOrigin,
  passwordsMatch,
  signWebSessionToken,
} from '../../foundation/security/web-session.js';
import { WEB_SESSION_COOKIE_NAME, WEB_SESSION_MAX_AGE_SECONDS } from '../../foundation/security/web-session-cookie.js';
import { readWebPassword, readWebSessionSecret } from '../auth.js';
import { json, type MindosServerResponse } from '../response.js';
import type { MindosRouteContext } from '../route-table.js';

/**
 * `POST /api/auth` logs a browser in with the Web password and sets the
 * session cookie; `DELETE` logs out. Shared by the Product Server and the
 * Next host (which delegates here), so both issue the same cookie.
 */

const loginRateLimiter = new AuthRateLimiter();

export function resetWebLoginRateLimiterForTests(): void {
  loginRateLimiter.clear();
}

/** CORS for an allowed browser origin, with credentials; nothing extra for others. */
function authCors(headers: Headers): Record<string, string> {
  const origin = headers.get('origin');
  if (!isAllowedCorsOrigin(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Credentials': 'true',
    Vary: 'Origin',
  };
}

export async function handleAuthLogin(ctx: MindosRouteContext): Promise<MindosServerResponse> {
  const cors = authCors(ctx.headers);
  const password = readWebPassword(ctx.services);
  if (!password) return json({ ok: false }, { status: 401, headers: cors });

  // Checked before the body is parsed, so a locked client costs a map lookup.
  const clientKey = clientIpFromHeaders(ctx.headers);
  const gate = loginRateLimiter.check(clientKey);
  if (!gate.allowed) {
    return json({ ok: false, error: 'Too many failed login attempts' }, {
      status: 429,
      headers: { ...cors, 'Retry-After': String(gate.retryAfterSeconds) },
    });
  }

  const body = await ctx.readJsonBody(16 * 1024).catch(() => null);
  if (!body || typeof body !== 'object') return json({ error: 'Invalid request body' }, { status: 400, headers: cors });
  if (!passwordsMatch((body as { password?: unknown }).password, password)) {
    loginRateLimiter.recordFailure(clientKey);
    return json({ ok: false }, { status: 401, headers: cors });
  }
  loginRateLimiter.reset(clientKey);

  const token = signWebSessionToken(
    { sub: 'user', exp: Math.floor(Date.now() / 1000) + WEB_SESSION_MAX_AGE_SECONDS },
    readWebSessionSecret(ctx.services),
  );
  const isHttps = ctx.headers.get('x-forwarded-proto') === 'https' || ctx.url.protocol === 'https:';
  // A cross-origin shell (Capacitor, remote Electron) needs SameSite=None, which browsers only accept with Secure.
  const sameSite = isAllowedCorsOrigin(ctx.headers.get('origin')) && isHttps ? 'None' : 'Lax';
  return json({ ok: true }, {
    headers: {
      ...cors,
      'Set-Cookie': `${WEB_SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=${sameSite}; Max-Age=${WEB_SESSION_MAX_AGE_SECONDS}; Path=/${isHttps ? '; Secure' : ''}`,
    },
  });
}

export function handleAuthLogout(ctx: MindosRouteContext): MindosServerResponse {
  return json({ ok: true }, {
    headers: { ...authCors(ctx.headers), 'Set-Cookie': `${WEB_SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Max-Age=0; Path=/` },
  });
}

/** Preflight for `/api/auth`: credentials are only allowed for local-network origins. */
export function authPreflightHeaders(headers: Headers): Record<string, string> {
  return authCors(headers);
}
