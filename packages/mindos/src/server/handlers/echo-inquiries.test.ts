import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMindosApp } from '../app.js';
import type { MindosRuntimeSettings } from '../runtime.js';
import { createDefaultMindosHttpServices, type MindosHttpServices } from '../services.js';

// Ported from packages/web/__tests__/api/echo-inquiries.test.ts when the routes
// moved into the core route table.

const state = vi.hoisted(() => ({ sessions: [] as unknown[], runs: [] as unknown[] }));
vi.mock('./agent-sessions.js', async (original) => ({
  ...await original<object>(),
  handleAgentSessionsGet: () => ({ status: 200, body: state.sessions }),
}));
vi.mock('../../agent/ledger/run-ledger.js', async (original) => ({
  ...await original<object>(),
  listAgentRuns: () => state.runs,
}));

const answer = 'The highest ranked model is best.';
const input = {
  requestId: 'inquiry-api',
  locale: 'en',
  sessionId: 's-inquiry',
  messageIndex: 1,
  messageHash: createHash('sha256').update(answer).digest('hex'),
};

const b64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');
function sessionToken(secret: string, exp = Math.floor(Date.now() / 1000) + 3600): string {
  const head = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ exp }))}`;
  return `${head}.${createHmac('sha256', secret).update(head).digest('base64url')}`;
}

let root: string;
let settings: MindosRuntimeSettings;
let services: MindosHttpServices;
let app: ReturnType<typeof createMindosApp>;
beforeEach(() => {
  vi.stubEnv('WEB_PASSWORD', '');
  vi.stubEnv('AUTH_TOKEN', '');
  vi.stubEnv('MINDOS_AUTH_TOKEN', '');
  vi.stubEnv('WEB_SESSION_SECRET', '');
  root = mkdtempSync(join(tmpdir(), 'mindos-echo-inquiries-'));
  settings = { mindRoot: root };
  services = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => settings });
  app = createMindosApp({ services, auth: 'host', staticFallback: false });
  state.sessions = [{
    id: input.sessionId,
    messages: [
      { role: 'user', content: 'Which model should we use?' },
      { role: 'assistant', content: answer },
    ],
  }];
  state.runs = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  services.dispose?.();
  rmSync(root, { recursive: true, force: true });
});

const req = (path: string, data?: unknown, method = 'POST', query = '', headers: Record<string, string> = {}) =>
  app.fetch(new Request('http://localhost' + path + query, {
    method,
    headers,
    ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
  }));
const POST = (data: unknown, headers: Record<string, string> = {}) => req('/api/echo/inquiries', data, 'POST', '', headers);
const PATCH = (data: unknown) => req('/api/echo/inquiries', data, 'PATCH');
const GET = (query = '', headers: Record<string, string> = {}) => req('/api/echo/inquiries', undefined, 'GET', query, headers);
const METHODS = (query = '', headers: Record<string, string> = {}) => req('/api/echo/inquiries/methods', undefined, 'GET', query, headers);

it('starts a private question only from a verified reply and serves summaries without private reasoning', async () => {
  const response = await POST(input);
  expect(response.status).toBe(200);
  const { inquiry } = await response.json();
  expect(inquiry.source.quote).toBe(answer);
  expect(inquiry.draft.question).toBe('Which model should we use?');
  expect((await (await POST(input)).json()).inquiry.id).toBe(inquiry.id);
  const saved = await PATCH({
    id: inquiry.id,
    version: inquiry.version,
    requestId: 'draft',
    action: 'save-draft',
    draft: { question: 'A useful question', explanationA: 'PRIVATE_EXPLANATION', explanationB: '', distinction: '', capability: '' },
  });
  expect(saved.status).toBe(200);
  const list = await GET();
  const data = await list.json();
  expect(data.inquiries[0].title).toBe('A useful question');
  expect(JSON.stringify(data)).not.toContain('PRIVATE_EXPLANATION');
  expect(list.headers.get('cache-control')).toBe('no-store');
  expect((await GET('?id=' + inquiry.id)).status).toBe(200);
  expect((await PATCH({ id: inquiry.id, version: inquiry.version, requestId: 'stale', action: 'archive', archived: true })).status).toBe(409);
});

it('refuses changed, missing, active or forged sources, cross-origin mutations and shared bearer access', async () => {
  expect((await POST({ ...input, messageHash: 'f'.repeat(64) })).status).toBe(409);
  expect((await POST({ ...input, messageIndex: 0 })).status).toBe(409);
  expect((await POST({ ...input, sessionId: 'missing' })).status).toBe(404);
  expect((await POST({ ...input, source: { quote: 'forged' } })).status).toBe(400);
  state.runs = [{ status: 'running' }];
  expect((await POST(input)).status).toBe(409);
  state.runs = [];
  expect((await POST(input, { Origin: 'https://other.example' })).status).toBe(403);
  expect((await GET('?id=../escape')).status).toBe(400);
  expect((await GET('?unknown=true')).status).toBe(400);
  settings = { mindRoot: root, webSessionSecret: 'secret', webPassword: 'password' };
  expect((await GET('', { Authorization: 'Bearer shared-agent' })).status).toBe(401);
});

it('accepts only a valid, unexpired owner session cookie once a Web password exists', async () => {
  settings = { mindRoot: root, webSessionSecret: 'secret', webPassword: 'password' };
  expect((await GET('', { Cookie: 'mindos-session=' + sessionToken('secret') })).status).toBe(200);
  expect((await GET('', { Cookie: 'mindos-session=' + sessionToken('secret', Math.floor(Date.now() / 1000) - 60) })).status).toBe(401);
  expect((await GET('', { Cookie: 'mindos-session=' + sessionToken('wrong-secret') })).status).toBe(401);
  expect((await GET('', { Cookie: 'mindos-session=not-a-token' })).status).toBe(401);
});

it('serves method choices privately without caching and rejects unknown parameters and shared access', async () => {
  const response = await METHODS();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ methods: [] });
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect((await METHODS('?scope=all')).status).toBe(400);
  settings = { mindRoot: root, webSessionSecret: 'secret', webPassword: 'password' };
  expect((await METHODS('', { Authorization: 'Bearer shared-agent' })).status).toBe(401);
});
