import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listContextAssets } from '../../knowledge.js';
import { createMindosApp } from '../app.js';
import { createDefaultMindosHttpServices, type MindosHttpServices } from '../services.js';

// Ported from packages/web/__tests__/api/echo-corrections.test.ts when the route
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

const content = 'This observational study proves causation.';
const body = { sessionId: 's-correction', messageIndex: 1, messageHash: createHash('sha256').update(content).digest('hex'), behavior: 'Check design before causal claims', scope: 'Research only', check: 'Causal claims cite supporting design' };

let root: string;
let services: MindosHttpServices;
let app: ReturnType<typeof createMindosApp>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mindos-echo-corrections-'));
  services = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => ({ mindRoot: root }) });
  app = createMindosApp({ services, auth: 'host', staticFallback: false });
  state.sessions = [{ id: body.sessionId, title: 'Research', messages: [{ role: 'user', content: 'Summarize the paper' }, { role: 'assistant', content }] }];
  state.runs = [];
});
afterEach(() => {
  services.dispose?.();
  rmSync(root, { recursive: true, force: true });
});
const POST = (input: unknown) => app.fetch(new Request('http://localhost/api/echo/corrections', { method: 'POST', body: JSON.stringify(input) }));

it('captures a server-verified correction as an idempotent private method without invented practice', async () => {
  const response = await POST(body);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const { loop } = await response.json();
  expect(loop.directMethod.behavior).toBe(body.behavior);
  expect(loop.reflection).toBeUndefined();
  expect(loop.attempts).toEqual([]);
  expect(loop.source.sessions[0].messageRefs[0].quote).toBe(content);
  expect(listContextAssets(root)).toEqual([]);
  expect((await (await POST(body)).json()).loop.id).toBe(loop.id);
});

it('rejects changed, missing, streaming or wrong-role sources and invalid input', async () => {
  expect((await POST({ ...body, messageHash: 'a'.repeat(64) })).status).toBe(409);
  expect((await POST({ ...body, messageIndex: 0 })).status).toBe(409);
  expect((await POST({ ...body, sessionId: 'missing' })).status).toBe(404);
  expect((await POST({ ...body, scope: '' })).status).toBe(400);
  state.runs = [{ status: 'running' }];
  expect((await POST(body)).status).toBe(409);
});
