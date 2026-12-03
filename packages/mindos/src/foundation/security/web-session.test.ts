import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AuthRateLimiter,
  clientIpFromHeaders,
  isAllowedCorsOrigin,
  passwordsMatch,
  readWebSessionCookie,
  signWebSessionToken,
  verifyWebSessionToken,
} from './web-session.js';
import { WEB_SESSION_COOKIE_NAME, WEB_SESSION_MAX_AGE_SECONDS, resolveWebSessionSecret } from './web-session-cookie.js';

const b64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

describe('web session tokens', () => {
  it('round-trips a session and rejects a wrong secret, a tampered body and an expired token', () => {
    const exp = Math.floor(Date.now() / 1000) + 60;
    const token = signWebSessionToken({ sub: 'user', exp }, 's3cret');
    expect(verifyWebSessionToken(token, 's3cret')).toMatchObject({ sub: 'user', exp });
    expect(verifyWebSessionToken(token, 'other')).toBeNull();
    const [h, , s] = token.split('.');
    expect(verifyWebSessionToken(`${h}.${b64url(JSON.stringify({ sub: 'admin', exp }))}.${s}`, 's3cret')).toBeNull();
    expect(verifyWebSessionToken(signWebSessionToken({ sub: 'user', exp: 1 }, 's3cret'), 's3cret')).toBeNull();
  });

  it('accepts tokens signed by the Web host (same HS256 encoding, Unicode payloads included)', () => {
    const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const body = b64url(JSON.stringify({ sub: '用户', exp: Math.floor(Date.now() / 1000) + 60 }));
    const sig = createHmac('sha256', 'k').update(`${header}.${body}`).digest('base64url');
    expect(verifyWebSessionToken(`${header}.${body}.${sig}`, 'k')).toMatchObject({ sub: '用户' });
  });

  it('rejects malformed tokens without throwing', () => {
    for (const bad of ['', 'a.b', 'a.b.c.d', '...', 'x.y.z', `${b64url('{')}.${b64url('{')}.zz`]) {
      expect(verifyWebSessionToken(bad, 'k')).toBeNull();
    }
    expect(verifyWebSessionToken('a.b.c', '')).toBeNull();
  });

  it('reads the session cookie among others and ignores lookalike names', () => {
    const headers = new Headers({ cookie: `other=1; x${WEB_SESSION_COOKIE_NAME}=no; ${WEB_SESSION_COOKIE_NAME}=tok.en.sig; last=2` });
    expect(readWebSessionCookie(headers)).toBe('tok.en.sig');
    expect(readWebSessionCookie(new Headers())).toBe('');
  });

  it('keeps the cookie contract the browser relies on', () => {
    expect(WEB_SESSION_COOKIE_NAME).toBe('mindos-session');
    expect(WEB_SESSION_MAX_AGE_SECONDS).toBe(7 * 24 * 3600);
    expect(resolveWebSessionSecret('pw', '  ')).toBe('pw');
    expect(resolveWebSessionSecret('pw', ' stable ')).toBe('stable');
  });
});

describe('login brakes and origins', () => {
  it('compares passwords in constant shape and never matches non-strings', () => {
    expect(passwordsMatch('pw', 'pw')).toBe(true);
    expect(passwordsMatch('pw ', 'pw')).toBe(false);
    expect(passwordsMatch(undefined, 'pw')).toBe(false);
    expect(passwordsMatch(123, '123')).toBe(false);
  });

  it('locks a client out after repeated failures and lets it in again after the lock', () => {
    let now = 0;
    const limiter = new AuthRateLimiter({ now: () => now });
    for (let i = 0; i < 5; i += 1) limiter.recordFailure('ip');
    const locked = limiter.check('ip');
    expect(locked.allowed).toBe(false);
    now += 31_000;
    expect(limiter.check('ip').allowed).toBe(true);
    expect(limiter.check('someone-else').allowed).toBe(true);
  });

  it('derives a bounded client key from proxy headers', () => {
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': '10.0.0.2, 1.1.1.1' }))).toBe('10.0.0.2');
    expect(clientIpFromHeaders(new Headers())).toBe('unknown');
    expect(clientIpFromHeaders(new Headers({ 'x-real-ip': 'x'.repeat(200) }))).toHaveLength(64);
  });

  it('allows local-network and app shells as CORS origins, nothing else', () => {
    for (const ok of ['http://localhost:4567', 'http://192.168.1.9:3000', 'capacitor://localhost', 'file://']) expect(isAllowedCorsOrigin(ok)).toBe(true);
    for (const no of ['https://evil.example', 'http://localhost.evil.com', '', null]) expect(isAllowedCorsOrigin(no)).toBe(false);
  });
});
