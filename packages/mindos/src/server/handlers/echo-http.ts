import { LearningError } from '../../knowledge.js';
import type { AiTaskRunnerLike } from '../../knowledge/echo/ai-task.js';
import { hasValidWebSession, readAuthToken, readWebPassword } from '../auth.js';
import { json, type MindosServerResponse } from '../response.js';
import type { MindosRouteContext } from '../route-table.js';
import type { MindosHttpServices } from '../services.js';
import type { StudyModelServices } from './study-model.js';

/**
 * Shared HTTP plumbing for the Echo, research and study routes: no-store JSON,
 * the learning-error status map, bounded body readers, the same-origin /
 * owner-session boundaries and the participant cookie helpers. Ported from the
 * Web host's `lib/research-http`, `lib/study-access-http` and route-local
 * helpers so both hosts answer with the same payloads and status codes.
 */

/** Host capabilities the Echo routes use. Every slot is optional; the Product Server defaults apply when absent. */
export type MindosEchoHostServices = {
  /** Tool-free model runner for Echo cards and imprints (the Web host keeps its own SDK client). */
  createAiTaskRunner?(): AiTaskRunnerLike;
  /** Isolated study / comparison model runtime (the Web host resolves provider settings its own way). */
  study?: Partial<StudyModelServices>;
  /** Absolute `cli.js` the session-context hook should run (the Web host knows its project root). */
  mindosCliPath?(): string;
  /** Receiving-Agent descriptors for method-check handoffs; defaults to the `/api/agent-runtimes` handler. */
  listAgentRuntimes?(): Promise<EchoAgentRuntimeDescriptor[]>;
};

export type EchoAgentRuntimeDescriptor = { id: string; kind: string; name: string; status: string };

export type EchoHttpContext = Pick<MindosRouteContext, 'request' | 'url' | 'headers' | 'services'>;

export const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export function noStore<T>(body: T, status = 200, headers: Record<string, string> = {}): MindosServerResponse<T> {
  return json(body, { status, headers: { ...NO_STORE, ...headers } });
}

const LEARNING_STATUS = { invalid: 400, conflict: 409, 'not-found': 404, storage: 500 } as const;

/** `{ code }` with the learning status map; anything that is not a LearningError is `storage` (500). */
export function learningFailure(error: unknown): MindosServerResponse<{ code: string }> {
  const code = error instanceof LearningError ? error.code : 'storage';
  return noStore({ code }, LEARNING_STATUS[code]);
}

export function learningStatus(code: keyof typeof LEARNING_STATUS): number {
  return LEARNING_STATUS[code];
}

/** `request.text()` capped by character count, as the Web routes did; throws on overflow. */
export async function readTextUpTo(request: Request, maxChars: number): Promise<string> {
  const text = await request.text();
  if (text.length > maxChars) throw new Error('Request too large');
  return text;
}

/** A JSON object body of at most `maxChars`; any failure becomes `LearningError('invalid', message)`. */
export async function readObjectBody(request: Request, maxChars: number, message: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readTextUpTo(request, maxChars));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid body');
    return value as Record<string, unknown>;
  } catch {
    throw new LearningError('invalid', message);
  }
}

/** Research / study body: streamed, 800 KB and 15 s bounded, object only. */
export async function readStudyBody(request: Request): Promise<Record<string, unknown>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = request.body?.getReader();
    if (!reader) throw new Error('Missing body');
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Upload timed out')), 15_000); });
    const decoder = new TextDecoder();
    let content = '';
    let bytes = 0;
    while (true) {
      const { value, done } = await Promise.race([reader.read(), deadline]);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 800_000) { await reader.cancel(); throw new Error('Too large'); }
      content += decoder.decode(value, { stream: true });
    }
    content += decoder.decode();
    const input: unknown = JSON.parse(content);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid body');
    return input as Record<string, unknown>;
  } catch {
    void reader?.cancel().catch(() => {});
    throw new LearningError('invalid', 'Invalid study request.');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Cross-site fetches and foreign `Origin`s are refused (CSRF); `Host` keeps the browser's address. */
export function sameOriginBoundary({ url, headers }: Pick<EchoHttpContext, 'url' | 'headers'>): MindosServerResponse | null {
  const origin = headers.get('origin');
  if (headers.get('sec-fetch-site') === 'cross-site') return noStore({ code: 'forbidden' }, 403);
  if (origin) {
    try {
      const expected = new URL(url.origin);
      expected.host = headers.get('host') ?? url.host;
      if (new URL(origin).origin !== origin || origin !== expected.origin) return noStore({ code: 'forbidden' }, 403);
    } catch {
      return noStore({ code: 'forbidden' }, 403);
    }
  }
  return null;
}

/**
 * Owner-only research surfaces. A shared Agent bearer token must not bypass a
 * configured browser password here: with a password, only a valid owner login
 * cookie passes. Open local instances keep their existing owner-access
 * contract; this is not a participant API.
 */
export function ownerBoundary(ctx: EchoHttpContext): MindosServerResponse | null {
  const denied = sameOriginBoundary(ctx);
  if (denied) return denied;
  if (readWebPassword(ctx.services) && !hasValidWebSession(ctx.headers, ctx.services)) return noStore({ code: 'unauthorized' }, 401);
  return null;
}

/**
 * Participant access exists only on a protected deployment: both an owner
 * token and a Web password, reached over HTTPS or on this machine.
 */
export function studyDeploymentBoundary(ctx: Pick<EchoHttpContext, 'url' | 'headers' | 'services'>): MindosServerResponse | null {
  const denied = sameOriginBoundary(ctx);
  if (denied) return denied;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(ctx.url.hostname);
  if (!readAuthToken(ctx.services) || !readWebPassword(ctx.services) || (!local && ctx.url.protocol !== 'https:')) {
    return noStore({ code: 'unavailable' }, 503);
  }
  return null;
}

export function readCookie(headers: Headers, name: string): string | undefined {
  for (const part of (headers.get('cookie') ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try { return decodeURIComponent(raw); } catch { return raw; }
  }
  return undefined;
}

export type CookieOptions = { path: string; maxAge: number; secure: boolean };

/** HttpOnly, SameSite=strict, path-scoped cookie, serialized the way Next's `cookies.set` writes it. */
export function serializeCookie(name: string, value: string, { path, maxAge, secure }: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`];
  if (maxAge) parts.push(`Expires=${new Date(Date.now() + maxAge * 1000).toUTCString()}`);
  parts.push(`Max-Age=${maxAge}`);
  if (secure) parts.push('Secure');
  parts.push('HttpOnly', 'SameSite=strict');
  return parts.join('; ');
}

export function readEchoHost(services: MindosHttpServices): MindosEchoHostServices {
  return services.echo ?? {};
}
