import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMindosApp } from '../app.js';
import type { MindosRuntimeSettings } from '../runtime.js';
import { createDefaultMindosHttpServices, type MindosHttpServices } from '../services.js';

// Ported from packages/web/__tests__/api/echo-coevolution.test.ts when the
// route moved into the core route table.

const state = vi.hoisted(() => ({ sessions: [] as unknown[], stories: [] as unknown[] }));
const delivery = vi.hoisted(() => vi.fn((): { status: string; message?: string } => ({ status: 'not-waiting' })));
vi.mock('./agent-sessions.js', async (original) => ({
  ...await original<object>(),
  handleAgentSessionsGet: () => ({ status: 200, body: state.sessions }),
}));
vi.mock('../../agent/ledger/run-ledger.js', async (original) => ({
  ...await original<object>(),
  listAgentRuns: () => [],
}));
vi.mock('../../knowledge/branch-replay/store.js', async (original) => ({
  ...await original<object>(),
  listBranchStories: () => state.stories,
}));
vi.mock('../../agent/tool/coevolution-decision-bridge.js', async (original) => ({
  ...await original<object>(),
  resolveCoevolutionDecisionBridge: delivery,
}));

const b64url = (value: string) => Buffer.from(value).toString('base64url');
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
  root = mkdtempSync(join(tmpdir(), 'mindos-echo-coevolution-'));
  settings = { mindRoot: root };
  services = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => settings });
  app = createMindosApp({ services, auth: 'host', staticFallback: false });
  state.sessions = [{
    id: 'session-1',
    title: 'A real task',
    messages: [
      { role: 'user', content: 'What should we check?' },
      { role: 'assistant', content: 'Compare the request ownership.' },
    ],
  }];
  state.stories = [];
  delivery.mockReset();
  delivery.mockReturnValue({ status: 'not-waiting' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  services.dispose?.();
  rmSync(root, { recursive: true, force: true });
});

const req = (data?: unknown, method = 'POST', query = '', headers: Record<string, string> = {}) =>
  app.fetch(new Request('http://localhost/api/echo/coevolution' + query, {
    method,
    headers,
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  }));
const POST = (data: unknown, headers: Record<string, string> = {}) => req(data, 'POST', '', headers);
const PATCH = (data: unknown) => req(data, 'PATCH');
const GET = (query = '', headers: Record<string, string> = {}) => req(undefined, 'GET', query, headers);

const input = { requestId: 'test-workspace', title: 'Review the decision', goal: 'Understand which evidence matters', mode: 'together' };

it('keeps archived tasks out of the active workspace picker', async () => {
  const { task } = await (await POST(input)).json();
  const archived = await PATCH({ id: task.id, version: task.version, requestId: 'archive-task', action: 'archive', archived: true });
  expect(archived.status).toBe(200);
  expect((await (await GET()).json()).tasks).toEqual([]);
});

it('starts a private manual task, persists mode, prepares an actual Agent draft and creates a correctly attributed inquiry', async () => {
  const response = await POST(input);
  expect(response.status).toBe(200);
  let { task } = await response.json();
  expect(task.source).toBeUndefined();
  const prepared = await PATCH({ id: task.id, version: task.version, requestId: 'prepare-1', action: 'prepare' });
  const data = await prepared.json();
  expect(prepared.status).toBe(200);
  expect(data.draft.prompt).toContain(task.id);
  task = data.task;
  const inquiryResponse = await PATCH({ id: task.id, version: task.version, requestId: 'inquiry-1', action: 'create-inquiry', locale: 'zh' });
  const inquiryData = await inquiryResponse.json();
  expect(inquiryResponse.status).toBe(200);
  expect(inquiryData.inquiry.source.kind).toBe('task');
  expect(inquiryData.inquiry.source.sessionId).toBeUndefined();
  const listed = await GET();
  expect(listed.headers.get('cache-control')).toContain('no-store');
  expect((await listed.json()).tasks).toHaveLength(1);
});

it('reads imported Claude evidence from saved server stories and refuses client-authored quotes', async () => {
  state.stories = [{
    id: 'replay-claude-real',
    title: '真实探索',
    source: {
      id: 'real',
      runtime: 'claude',
      title: '真实来源',
      messages: [
        { id: 'u1', role: 'user', text: '怎么解决竞态？' },
        { id: 'a1', role: 'assistant', text: '可以取消旧请求或校验项目归属。' },
        { id: 'u2', role: 'user', text: '只取消还不够，旧请求可能已经返回。' },
        { id: 'a2', role: 'assistant', text: '同时校验请求归属。' },
      ],
    },
  }];
  const response = await POST({ ...input, storyId: 'replay-claude-real' });
  const data = await response.json();
  expect(response.status).toBe(200);
  expect(data.task.source.kind).toBe('replay');
  expect(data.task.source.runtime).toBe('claude');
  expect(data.task.source.quote).toBe('可以取消旧请求或校验项目归属。');
  expect(data.task.source.excerpts).toContainEqual({ messageId: 'u2', role: 'user', quote: '只取消还不够，旧请求可能已经返回。' });
  expect((await POST({ ...input, requestId: 'forged', source: { sessionId: 's', messageIndex: 1, messageHash: 'a'.repeat(64), quote: 'FORGED' } })).status).toBe(400);
  expect((await POST({ ...input, requestId: 'missing', storyId: 'replay-claude-missing' })).status).toBe(404);
});

it('verifies completed native sources and rejects stale versions, invalid bodies, cross-origin and shared bearer access', async () => {
  const source = { sessionId: 'session-1', messageIndex: 1, messageHash: createHash('sha256').update('Compare the request ownership.').digest('hex') };
  const response = await POST({ ...input, source });
  const { task } = await response.json();
  expect(response.status).toBe(200);
  expect(task.source.quote).toBe('Compare the request ownership.');
  expect((await POST({ ...input, requestId: 'changed', source: { ...source, messageHash: 'a'.repeat(64) } })).status).toBe(409);
  expect((await PATCH({ id: task.id, version: 50, requestId: 'stale', action: 'set-mode', mode: 'try' })).status).toBe(409);
  expect((await POST(null)).status).toBe(400);
  expect((await GET('?id=../x')).status).toBe(400);
  expect((await GET('?unknown=1')).status).toBe(400);
  expect((await POST(input, { Origin: 'https://other.example' })).status).toBe(403);
  settings = { mindRoot: root, webSessionSecret: 'secret', webPassword: 'password' };
  expect((await GET('', { Authorization: 'Bearer shared-agent' })).status).toBe(401);
  // Only a valid, unexpired owner login cookie passes once a password exists.
  expect((await GET('', { Cookie: 'mindos-session=' + sessionToken('secret') })).status).toBe(200);
  expect((await GET('', { Cookie: 'mindos-session=' + sessionToken('secret', Math.floor(Date.now() / 1000) - 60) })).status).toBe(401);
  expect((await GET('', { Cookie: 'mindos-session=' + sessionToken('other-secret') })).status).toBe(401);
});

it('delivers a committed canvas choice on every retry and accepts an identical concurrent choice without rewriting it', async () => {
  let { task } = await (await POST(input)).json();
  ({ task } = await (await PATCH({
    id: task.id,
    version: task.version,
    requestId: 'decision',
    action: 'add-decision',
    question: 'Choose?',
    options: [
      { id: 'a', label: 'Inspect', tradeoff: 'Slower but informative' },
      { id: 'b', label: 'Restart', tradeoff: 'Fast but hides cause' },
    ],
  })).json());
  const command = {
    id: task.id,
    version: task.version,
    requestId: 'canvas-choice',
    action: 'choose-decision',
    decisionId: task.decisions[0].id,
    optionId: 'a',
    prediction: 'We will find the stale response',
    confidence: 70,
  };
  delivery.mockReturnValue({ status: 'delivered' });
  const saved = await PATCH(command);
  const data = await saved.json();
  expect(saved.status).toBe(200);
  expect(data.decisionDelivery.status).toBe('delivered');
  expect((await PATCH(command)).status).toBe(200);
  expect(delivery).toHaveBeenCalledTimes(2);
  const concurrent = await PATCH({ ...command, requestId: 'second-surface-choice' });
  expect(concurrent.status).toBe(200);
  expect((await concurrent.json()).task.version).toBe(data.task.version);
  expect((await PATCH({ ...command, requestId: 'different-choice', optionId: 'b' })).status).toBe(409);
});
