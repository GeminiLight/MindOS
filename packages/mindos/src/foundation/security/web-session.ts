import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { WEB_SESSION_COOKIE_NAME } from './web-session-cookie.js';

/**
 * Web login primitives shared by every host: the HS256 session token, the
 * constant-time password check, the brute-force brake and the CORS origin
 * allowlist. The Next proxy and the Product Server both use these, so a
 * session issued by one host is valid on the other and the rules cannot drift.
 */

const HEADER = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');

function sign(data: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(data).digest();
}

export function signWebSessionToken(payload: Record<string, unknown>, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${HEADER}.${body}.${sign(`${HEADER}.${body}`, secret).toString('base64url')}`;
}

/** The payload of a well-formed, correctly signed, unexpired token; null otherwise (never throws). */
export function verifyWebSessionToken(token: string, secret: string): Record<string, unknown> | null {
  if (!secret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts as [string, string, string];
  try {
    const expected = sign(`${header}.${body}`, secret);
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as unknown;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const exp = (payload as { exp?: unknown }).exp;
    if (typeof exp === 'number' && Date.now() / 1000 > exp) return null;
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The session cookie value from a request's Cookie header, or ''. */
export function readWebSessionCookie(headers: Headers): string {
  for (const part of (headers.get('cookie') ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === WEB_SESSION_COOKIE_NAME) return part.slice(eq + 1).trim();
  }
  return '';
}

/**
 * Constant-time password check. Both sides are hashed to a fixed 32-byte
 * digest first so timingSafeEqual never throws on length mismatch and the
 * comparison time does not depend on how much matches. Non-strings never match.
 */
export function passwordsMatch(candidate: unknown, expected: string): boolean {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
  const a = createHash('sha256').update(candidate, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

export interface AuthRateLimiterOptions {
  /** Failures within the window before a client is locked out. */
  maxFailures: number;
  /** A client's failure streak is forgotten this long after its last failure. */
  windowMs: number;
  /** Lock duration once the threshold is reached; doubles per further failure. */
  baseLockMs: number;
  /** Upper bound for the exponential backoff. */
  maxLockMs: number;
  /** Bound on tracked clients so a scan cannot grow the map without limit. */
  maxEntries: number;
  now: () => number;
}

export const AUTH_RATE_LIMIT_DEFAULTS: Readonly<Omit<AuthRateLimiterOptions, 'now'>> = {
  maxFailures: 5,
  windowMs: 15 * 60_000,
  baseLockMs: 30_000,
  maxLockMs: 15 * 60_000,
  maxEntries: 10_000,
};

type FailureEntry = { failures: number; lastFailureAt: number; lockedUntil: number };

export type AuthRateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * In-memory per-client failure counter with exponential backoff. Process-local
 * by design: a restart clearing the counters is acceptable for a login brake.
 * Keys are client IPs from proxy headers; without a trusted reverse proxy every
 * client shares the `unknown` bucket, which still caps the total guess rate.
 */
export class AuthRateLimiter {
  private readonly entries = new Map<string, FailureEntry>();
  private readonly options: AuthRateLimiterOptions;

  constructor(options: Partial<AuthRateLimiterOptions> = {}) {
    this.options = { ...AUTH_RATE_LIMIT_DEFAULTS, now: Date.now, ...options };
  }

  get size(): number {
    return this.entries.size;
  }

  check(key: string): AuthRateLimitDecision {
    const entry = this.entries.get(key);
    if (!entry) return { allowed: true };
    const now = this.options.now();
    if (entry.lockedUntil > now) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)) };
    }
    if (this.isExpired(entry, now)) this.entries.delete(key);
    return { allowed: true };
  }

  recordFailure(key: string): void {
    const now = this.options.now();
    const previous = this.entries.get(key);
    const entry: FailureEntry = previous && !this.isExpired(previous, now)
      ? previous
      : { failures: 0, lastFailureAt: now, lockedUntil: 0 };
    entry.failures += 1;
    entry.lastFailureAt = now;
    if (entry.failures >= this.options.maxFailures) {
      const exponent = entry.failures - this.options.maxFailures;
      entry.lockedUntil = now + Math.min(this.options.baseLockMs * 2 ** exponent, this.options.maxLockMs);
    }
    // Re-insert so Map iteration order doubles as least-recently-failed order.
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.evict(now);
  }

  reset(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  private isExpired(entry: FailureEntry, now: number): boolean {
    return entry.lockedUntil <= now && now - entry.lastFailureAt > this.options.windowMs;
  }

  private evict(now: number): void {
    if (this.entries.size <= this.options.maxEntries) return;
    for (const [key, entry] of this.entries) {
      if (this.isExpired(entry, now)) this.entries.delete(key);
      if (this.entries.size <= this.options.maxEntries) return;
    }
    for (const key of this.entries.keys()) {
      this.entries.delete(key);
      if (this.entries.size <= this.options.maxEntries) return;
    }
  }
}

/** Best-effort client identity for rate limiting, from proxy headers. */
export function clientIpFromHeaders(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0] ?? '';
  const raw = (forwarded.trim() || headers.get('x-real-ip') || '')
    .replace(/[^\x21-\x7e]/g, '')
    .slice(0, 64);
  return raw || 'unknown';
}

/**
 * Browser origins allowed to call the MindOS API cross-origin with credentials:
 * local network, Capacitor / Electron remote shells and `file://` pages.
 * Non-browser clients send no Origin and never need CORS; the browser
 * extension fetches through MV3 host_permissions, which exempts it as well.
 */
export const ALLOWED_ORIGIN_PATTERNS: readonly RegExp[] = [
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
  /^https?:\/\/\[::1\](:\d+)?$/,
  /^https?:\/\/10\.\d{1,3}\.\d{1,3}\.\d{1,3}(:\d+)?$/,
  /^https?:\/\/172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}(:\d+)?$/,
  /^https?:\/\/192\.168\.\d{1,3}\.\d{1,3}(:\d+)?$/,
  /^capacitor:\/\//,
  /^file:\/\//,
];

export function isAllowedCorsOrigin(origin: string | null | undefined): origin is string {
  if (typeof origin !== 'string' || !origin) return false;
  return ALLOWED_ORIGIN_PATTERNS.some((pattern) => pattern.test(origin));
}
