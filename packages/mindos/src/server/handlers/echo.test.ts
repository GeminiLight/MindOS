import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiTaskRunner, type AiTaskModelClient } from '../../knowledge/echo/ai-task.js';
import { createMindosApp } from '../app.js';
import type { MindosRuntimeSettings } from '../runtime.js';
import { createDefaultMindosHttpServices, type MindosHttpServices } from '../services.js';
import { handleAgentSessionsPost } from './agent-sessions.js';
import { listContentChangesFromLog } from './change-log-store.js';
import { ECHO_MODEL_NOT_CONFIGURED } from './echo-host.js';

/**
 * Echo notes and card generation on the Product Server default services: no
 * Web model client, so generation runs through the core runner over the
 * configured provider, and degrades to deterministic cards (never a 500) when
 * no model is configured.
 */

const cleanups: Array<() => void> = [];
let root: string;
let settings: MindosRuntimeSettings;

beforeEach(() => {
  for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'AI_PROVIDER']) vi.stubEnv(key, '');
  root = mkdtempSync(join(tmpdir(), 'mindos-echo-handlers-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  settings = { mindRoot: root } as MindosRuntimeSettings;
});
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  vi.unstubAllEnvs();
});

function server(extra: Partial<MindosHttpServices> = {}) {
  const services = { ...createDefaultMindosHttpServices({ homeDir: root, readSettings: () => settings }), ...extra };
  cleanups.push(() => services.dispose?.());
  return { services, app: createMindosApp({ services, auth: 'host', staticFallback: false }) };
}

function seedSession(services: MindosHttpServices) {
  const now = Date.now();
  handleAgentSessionsPost({ session: {
    id: 'echo-session', title: 'Echo source', createdAt: now - 30 * 60_000, updatedAt: now - 5 * 60_000,
    messages: [
      { role: 'user', content: 'We decided to keep the parser pure and test it first.' },
      { role: 'assistant', content: 'Kept the parser pure; tests now cover the edge cases.' },
    ],
  } }, { storePath: services.agentSessionsStorePath });
}

const send = (app: ReturnType<typeof server>['app'], path: string, method: string, body?: unknown) =>
  app.fetch(new Request('http://localhost' + path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }));

describe('Echo on the Product Server', () => {
  it('saves an Echo note, records the content change and tells the host the tree changed', async () => {
    const onChanged = vi.fn();
    const { app } = server({ knowledgeWrites: { onChanged } });
    const saved = await send(app, '/api/echo', 'POST', { op: 'save', segment: 'growth', markdown: '# Growth\n\nA note.' });
    expect(saved.status).toBe(200);
    const { item } = await saved.json();
    expect(item.path).toMatch(/^Echo\//);
    expect(listContentChangesFromLog(root, {}).some((event) => event.path === item.path && event.op === 'create_file')).toBe(true);
    expect(onChanged).toHaveBeenCalledWith({ treeChanged: true, paths: [item.path] });
    const listed = await (await send(app, '/api/echo?segment=growth', 'GET')).json();
    expect(listed.items.map((entry: { path: string }) => entry.path)).toContain(item.path);
    expect((await send(app, '/api/echo', 'POST', 'not json')).status).toBe(400);
    expect((await send(app, '/api/echo', 'POST', { op: 'save', segment: 'nope', markdown: 'x' })).status).toBe(400);
  });

  it('generates deterministic cards with a configure-a-model message when no provider is configured', async () => {
    const { app, services } = server();
    seedSession(services);
    for (const [path, body] of [['/api/echo/cards', { segment: 'insight', trigger: 'manual' }], ['/api/echo/imprints', { trigger: 'manual' }]] as const) {
      const response = await send(app, path, 'POST', body);
      expect(response.status, path).toBe(200);
      const payload = await response.json();
      expect(payload.extraction.mode).toBe('deterministic');
      expect(payload.extraction.error).toBe(ECHO_MODEL_NOT_CONFIGURED);
      expect(payload.state.lastGenerationError).toBe(ECHO_MODEL_NOT_CONFIGURED);
      expect(payload.cards.length).toBeGreaterThan(0);
    }
  });

  it('uses a host-injected AI task runner instead of the core default', async () => {
    const completeText = vi.fn<AiTaskModelClient['completeText']>(async () => ({
      text: JSON.stringify({ cards: [] }),
      model: { provider: 'fixture', name: 'fixture-model' },
    }));
    const { app, services } = server({ echo: { createAiTaskRunner: () => new AiTaskRunner({ completeText }) } });
    seedSession(services);
    const response = await send(app, '/api/echo/cards', 'POST', { segment: 'insight', trigger: 'manual' });
    expect(response.status).toBe(200);
    expect(completeText).toHaveBeenCalledTimes(1);
    expect((await response.json()).extraction.mode).toBe('lm');
  });

  it('sends one completion to the configured OpenAI-compatible provider through the core runner', async () => {
    settings = { mindRoot: root, ai: { activeProvider: 'p_fixture', providers: [{ id: 'p_fixture', name: 'Fixture', protocol: 'openai', apiKey: 'sk-test', model: 'fixture-model', baseUrl: 'http://127.0.0.1:9/v1' }] } } as MindosRuntimeSettings;
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify({ cards: [] }) } }] }));
    vi.stubGlobal('fetch', fetch);
    try {
      const { app, services } = server();
      seedSession(services);
      const response = await send(app, '/api/echo/imprints', 'POST', { trigger: 'manual' });
      expect(response.status).toBe(200);
      expect((await response.json()).extraction).toMatchObject({ mode: 'lm' });
      expect(fetch).toHaveBeenCalledTimes(1);
      const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('http://127.0.0.1:9/v1/chat/completions');
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-test');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('method-check handoffs on the Product Server', () => {
  it('refuses unknown or unavailable receiving Agents before creating an untraceable handoff', async () => {
    const descriptor = { id: 'claude', kind: 'claude', name: 'Claude Code', status: 'available' };
    let runtimes: unknown[] = [descriptor];
    const listAgentRuntimes = vi.fn(async () => runtimes as never);
    const { app } = server({ echo: { listAgentRuntimes } });
    try {
      const id = 'methodcheck-' + '0'.repeat(24);
      for (const target of [{ id: 'invented', kind: 'claude', name: 'Unknown' }, { id: 'claude', kind: 'codex', name: 'Wrong adapter' }]) {
        expect((await send(app, '/api/echo/method-checks', 'PATCH', { action: 'handoff', id, version: 1, target })).status).toBe(409);
      }
      runtimes = [{ ...descriptor, status: 'unavailable' }];
      expect((await send(app, '/api/echo/method-checks', 'PATCH', { action: 'handoff', id, version: 1, target: descriptor })).status).toBe(409);
      expect(listAgentRuntimes).toHaveBeenCalledTimes(3);
    } finally {
      listAgentRuntimes.mockReset();
    }
  });
});
