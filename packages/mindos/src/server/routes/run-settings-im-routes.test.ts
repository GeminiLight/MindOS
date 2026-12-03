import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMindosApp } from '../app.js';
import { MINDOS_SERVER_ROUTES } from '../contract.js';
import { createDefaultMindosHttpServices, type MindosHttpServices } from '../services.js';
import type { MindosRuntimeSettings } from '../runtime.js';
import { setMindRootResolverForTests } from '../../foundation/mind-root/index.js';
import {
  getAgentRun,
  resetAgentRunsForTest,
  startAgentRun,
} from '../../agent/ledger/run-ledger.js';
import {
  registerAgentRunCancelHandler,
  resetAgentRunCancellationForTest,
} from '../../agent/ledger/run-cancellation.js';
import { resetSkillMarketCacheForTests } from '../handlers/skill-market.js';

// vitest's VM has no callback for `new Function` imports; the Product Server loads pi natively.
vi.mock('../../foundation/native-import.js', () => ({ nativeImport: (specifier: string) => import(specifier) }));

/**
 * Product Server parity for the run-control, settings, skill-market and Feishu
 * routes that used to exist only in the Next host (spec-product-server-route-parity
 * groups A and D). Every request runs against the default Product Server
 * services, the same assembly an npm install serves.
 */

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeRoot(prefix = 'mindos-run-settings-im-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function makeServices(root: string, settings: Partial<MindosRuntimeSettings> = {}, extra: Partial<MindosHttpServices> = {}): MindosHttpServices {
  const services = createDefaultMindosHttpServices({
    homeDir: root,
    readSettings: () => ({ mindRoot: root, ...settings }),
  });
  cleanups.push(() => services.dispose?.());
  return { ...services, ...extra };
}

function hostApp(services: MindosHttpServices) {
  return createMindosApp({ services, auth: 'host', staticFallback: false });
}

function post(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const MOVED_ROUTES = [
  { method: 'POST', path: '/api/agent-runs/cancel' },
  { method: 'GET', path: '/api/agent-runtimes/external-sessions' },
  { method: 'POST', path: '/api/settings/model-thinking' },
  { method: 'GET', path: '/api/skill-market/search' },
  { method: 'POST', path: '/api/im/webhook/feishu' },
  { method: 'POST', path: '/api/im/feishu/long-connection/event' },
] as const;

describe('Product Server serves the run / settings / IM routes the Next host owned', () => {
  it('declares every moved route in the contract, behind auth like the Next proxy', () => {
    for (const { method, path } of MOVED_ROUTES) {
      const route = MINDOS_SERVER_ROUTES.find((entry) => entry.method === method && entry.path === path);
      expect(route, `${method} ${path}`).toBeDefined();
      // The Next proxy derives its public allow-list from this contract; none of these were public there.
      expect(route?.auth, `${method} ${path}`).toBe('required');
    }
  });

  it('answers none of the moved routes with 404', async () => {
    const root = makeRoot();
    const app = hostApp(makeServices(root));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ skills: [] }), { status: 200 })));
    for (const { method, path } of MOVED_ROUTES) {
      const res = await app.fetch(method === 'GET'
        ? new Request(`http://localhost${path}?runtimeId=unknown-runtime`)
        : post(path, {}));
      expect(res.status, `${method} ${path}`).not.toBe(404);
    }
  });

  it('rejects unauthenticated calls when the server has a token (contract auth)', async () => {
    const root = makeRoot();
    const services = makeServices(root, { authToken: 'secret-token' });
    const app = createMindosApp({ services, staticFallback: false });
    for (const { method, path } of MOVED_ROUTES) {
      const res = await app.fetch(method === 'GET' ? new Request(`http://localhost${path}`) : post(path, {}));
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });
});

describe('POST /api/agent-runs/cancel', () => {
  let root: string;

  beforeEach(() => {
    root = makeRoot('mindos-agent-runs-cancel-');
    setMindRootResolverForTests(() => root);
    resetAgentRunsForTest();
    resetAgentRunCancellationForTest();
    cleanups.push(() => {
      resetAgentRunCancellationForTest();
      resetAgentRunsForTest();
      setMindRootResolverForTests(null);
    });
  });

  it('cancels the run tree and dispatches the registered cancel handlers of the lane that started it', async () => {
    const app = hostApp(makeServices(root));
    const rootRun = startAgentRun({ agentKind: 'native-runtime', runtimeId: 'codex', chatSessionId: 'chat-1', inputSummary: 'root' });
    const child = startAgentRun({ agentKind: 'acp', runtimeId: 'gemini', rootRunId: rootRun.id, parentRunId: rootRun.id, inputSummary: 'child' });
    const rootHandler = vi.fn();
    const childHandler = vi.fn();
    registerAgentRunCancelHandler(rootRun.id, rootHandler);
    registerAgentRunCancelHandler(child.id, childHandler);

    const res = await app.fetch(post('/api/agent-runs/cancel', { rootRunId: rootRun.id, chatSessionId: 'chat-1' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, rootRunId: rootRun.id });
    expect(getAgentRun(rootRun.id)?.status).toBe('canceled');
    expect(getAgentRun(child.id)?.status).toBe('canceled');
    expect(rootHandler).toHaveBeenCalledWith(expect.objectContaining({
      reason: 'Agent run was stopped by the user.',
      metadata: expect.objectContaining({ canceledBy: 'user', source: 'agent-runs-cancel-api', chatSessionId: 'chat-1' }),
    }));
    expect(childHandler).toHaveBeenCalledTimes(1);
  });

  it('refuses to cancel a run that belongs to another chat session', async () => {
    const app = hostApp(makeServices(root));
    const run = startAgentRun({ agentKind: 'native-runtime', runtimeId: 'claude', chatSessionId: 'chat-a', inputSummary: 'a' });
    const handler = vi.fn();
    registerAgentRunCancelHandler(run.id, handler);

    const res = await app.fetch(post('/api/agent-runs/cancel', { rootRunId: run.id, chatSessionId: 'chat-b' }));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'rootRunId does not belong to this chat session' });
    expect(getAgentRun(run.id)?.status).not.toBe('canceled');
    expect(handler).not.toHaveBeenCalled();
  });

  it('is a no-op success for an unknown or already finished run', async () => {
    const app = hostApp(makeServices(root));
    const res = await app.fetch(post('/api/agent-runs/cancel', { rootRunId: 'run-does-not-exist' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, rootRunId: 'run-does-not-exist' });
  });

  it.each([
    ['invalid JSON', '{not json', 'JSON body is required'],
    ['a non-object body', '[1,2]', 'JSON body must be an object'],
    ['a blank rootRunId', { rootRunId: '   ' }, 'rootRunId is required'],
    ['a missing rootRunId', {}, 'rootRunId is required'],
  ])('answers 400 for %s', async (_label, body, error) => {
    const app = hostApp(makeServices(root));
    const res = await app.fetch(post('/api/agent-runs/cancel', body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error });
  });
});

describe('GET /api/agent-runtimes/external-sessions', () => {
  it('requires a runtimeId', async () => {
    const app = hostApp(makeServices(makeRoot()));
    const res = await app.fetch(new Request('http://localhost/api/agent-runtimes/external-sessions'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'runtimeId is required' });
  });

  it('lists an unsupported runtime as an empty, uncached session list', async () => {
    const app = hostApp(makeServices(makeRoot()));
    const res = await app.fetch(new Request('http://localhost/api/agent-runtimes/external-sessions?runtimeId=not-a-runtime&limit=5'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ sessions: [] });
  });

  it('reads native transcripts from the services home, not the process home', async () => {
    const home = makeRoot('mindos-external-sessions-home-');
    const cwd = join(home, 'repo');
    mkdirSync(cwd, { recursive: true });
    const project = join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'session-1.jsonl'), [
      JSON.stringify({ type: 'user', sessionId: 'session-1', cwd, timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: 'hello from claude' } }),
      JSON.stringify({ type: 'assistant', sessionId: 'session-1', cwd, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'hi there' }] } }),
    ].join('\n'));
    const app = hostApp(makeServices(home));

    const res = await app.fetch(new Request('http://localhost/api/agent-runtimes/external-sessions?runtimeId=claude'));

    expect(res.status).toBe(200);
    const body = await res.json() as { sessions: Array<{ id?: string; title?: string }> };
    expect(body.sessions).toEqual([expect.objectContaining({ id: 'session-1', title: 'hello from claude' })]);
  });

  it('maps native browser errors to their status on the paged browser', async () => {
    const app = hostApp(makeServices(makeRoot()));
    const badCursor = await app.fetch(new Request('http://localhost/api/agent-runtimes/external-sessions?runtimeId=claude&page=1&cursor=nope'));
    expect(badCursor.status).toBe(400);
    expect((await badCursor.json()).error).toMatch(/cursor/i);

    const unsupported = await app.fetch(new Request('http://localhost/api/agent-runtimes/external-sessions?runtimeId=not-a-runtime&page=1'));
    expect(unsupported.status).toBe(501);

    const gone = await app.fetch(new Request('http://localhost/api/agent-runtimes/external-sessions?runtimeId=claude&page=1&sessionId=gone'));
    expect(gone.status).toBe(404);
  });

  it('answers 500 with the message when a transcript store throws unexpectedly', async () => {
    const adapters = await import('../../agent/runtime/adapters/session-transcripts/registry.js');
    vi.spyOn(adapters, 'listRuntimeSessionTranscripts').mockRejectedValueOnce(new Error('disk on fire'));
    const app = hostApp(makeServices(makeRoot()));
    const res = await app.fetch(new Request('http://localhost/api/agent-runtimes/external-sessions?runtimeId=claude'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'disk on fire' });
  });

  it('returns a paged metadata listing without caching', async () => {
    const app = hostApp(makeServices(makeRoot()));
    const res = await app.fetch(new Request('http://localhost/api/agent-runtimes/external-sessions?runtimeId=claude&page=1&limit=5'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ sessions: [], nextCursor: null });
  });
});

describe('POST /api/settings/model-thinking', () => {
  const providerSettings: Partial<MindosRuntimeSettings> = {
    ai: {
      activeProvider: 'p_openai',
      providers: [{ id: 'p_openai', name: 'OpenAI', protocol: 'openai', apiKey: 'secret', model: 'gpt-5.4', baseUrl: '' }],
    },
  } as Partial<MindosRuntimeSettings>;

  it('returns the model-level effort options from a host resolver without exposing credentials', async () => {
    const resolveModel = vi.fn().mockResolvedValue({ model: { id: 'gpt-5.4', reasoning: true }, modelName: 'gpt-5.4' });
    const getSupportedThinkingLevels = vi.fn().mockResolvedValue(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']);
    const app = hostApp(makeServices(makeRoot(), providerSettings, {
      settingsModelThinking: { resolveModel, getSupportedThinkingLevels },
    }));

    const res = await app.fetch(post('/api/settings/model-thinking', { provider: 'p_openai', model: 'gpt-5.4' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      provider: 'p_openai',
      model: 'gpt-5.4',
      reasoning: true,
      defaultLevel: 'off',
      levels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    });
    expect(resolveModel).toHaveBeenCalledWith(expect.objectContaining({ provider: 'openai', apiKey: 'secret', model: 'gpt-5.4' }));
  });

  it('clamps the configured default level to what the model supports', async () => {
    const app = hostApp(makeServices(makeRoot(), { ...providerSettings, agent: { thinkingLevel: 'max' } } as Partial<MindosRuntimeSettings>, {
      settingsModelThinking: {
        resolveModel: async () => ({ model: { id: 'm' }, modelName: 'm' }),
        getSupportedThinkingLevels: async () => ['off', 'low', 'high'],
      },
    }));
    const res = await app.fetch(post('/api/settings/model-thinking', {}));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ provider: 'p_openai', defaultLevel: 'high', levels: ['off', 'low', 'high'] });
  });

  it('resolves a catalog model on the Product Server without a host resolver', async () => {
    const app = hostApp(makeServices(makeRoot(), {
      ai: { activeProvider: 'p_anthropic', providers: [{ id: 'p_anthropic', name: 'Anthropic', protocol: 'anthropic', apiKey: '', model: 'claude-sonnet-4-5', baseUrl: '' }] },
    } as Partial<MindosRuntimeSettings>));
    const res = await app.fetch(post('/api/settings/model-thinking', { provider: 'p_anthropic' }));
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; model: string; reasoning: boolean; levels: string[]; defaultLevel: string };
    expect(body).toMatchObject({ ok: true, provider: 'p_anthropic', model: 'claude-sonnet-4-5', defaultLevel: 'off' });
    expect(body.levels[0]).toBe('off');
    expect(body.reasoning).toBe(body.levels.some((level) => level !== 'off'));
  });

  it('reports only off for a model the catalog does not list', async () => {
    const app = hostApp(makeServices(makeRoot(), providerSettings));
    const res = await app.fetch(post('/api/settings/model-thinking', { provider: 'p_openai', model: 'private-model-xyz' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, model: 'private-model-xyz', reasoning: false, levels: ['off'], defaultLevel: 'off' });
  });

  it('rejects a stale provider selection instead of silently using another credential', async () => {
    const resolveModel = vi.fn();
    const app = hostApp(makeServices(makeRoot(), providerSettings, { settingsModelThinking: { resolveModel } }));
    for (const provider of ['p_missing', 'not-a-provider']) {
      const res = await app.fetch(post('/api/settings/model-thinking', { provider, model: 'gpt-5.4' }));
      expect(res.status, provider).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: 'Provider not found' });
    }
    expect(resolveModel).not.toHaveBeenCalled();
  });

  it('answers 400 when nothing is selected and nothing is configured', async () => {
    const app = hostApp(makeServices(makeRoot()));
    const res = await app.fetch(post('/api/settings/model-thinking', {}));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'Provider not found' });
  });

  it('answers 400 for an invalid JSON body', async () => {
    const app = hostApp(makeServices(makeRoot(), providerSettings));
    const res = await app.fetch(post('/api/settings/model-thinking', '{oops'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'Invalid JSON body' });
  });

  it('answers 500 with the resolver message when the model cannot be resolved', async () => {
    const app = hostApp(makeServices(makeRoot(), providerSettings, {
      settingsModelThinking: { resolveModel: async () => { throw new Error('catalog offline'); } },
    }));
    const res = await app.fetch(post('/api/settings/model-thinking', {}));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'catalog offline' });
  });
});

describe('GET /api/skill-market/search', () => {
  beforeEach(() => {
    resetSkillMarketCacheForTests();
  });

  function writeSkill(baseDir: string, name: string) {
    const skillDir = join(baseDir, name);
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\n\nBody`, 'utf-8');
  }

  it('returns skills.sh results with the local installed state overlaid', async () => {
    const root = makeRoot();
    writeSkill(join(root, '.agents', 'skills'), 'git-commit');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      query: 'github',
      searchType: 'fuzzy',
      count: 2,
      duration_ms: 88,
      skills: [
        { id: 'github/awesome-copilot/git-commit', skillId: 'git-commit', name: 'git-commit', installs: 35617, source: 'github/awesome-copilot' },
        { id: 'xixu-me/skills/github-actions-docs', skillId: 'github-actions-docs', name: 'github-actions-docs', installs: 221336, source: 'xixu-me/skills' },
      ],
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const app = hostApp(makeServices(root));

    const res = await app.fetch(new Request('http://localhost/api/skill-market/search?q=github&limit=2'));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://skills.sh/api/search?q=github&limit=2&offset=0',
      expect.objectContaining({ headers: { Accept: 'application/json' }, signal: expect.any(AbortSignal) }),
    );
    expect(json.ok).toBe(true);
    expect(json.catalog).toMatchObject({
      query: 'github',
      defaultedQuery: false,
      counts: { total: 2, returned: 2, installed: 1, available: 1, installable: 2 },
    });
    expect(json.catalog.skills).toEqual([
      expect.objectContaining({ skillId: 'git-commit', installed: true, installedOrigin: 'agents-global', installCommand: 'npx skills add github/awesome-copilot --skill git-commit' }),
      expect.objectContaining({ skillId: 'github-actions-docs', installed: false, repoUrl: 'https://github.com/xixu-me/skills' }),
    ]);
    expect(json.upstream).toMatchObject({ query: 'github', searchType: 'fuzzy', durationMs: 88 });
    expect(json.cache).toMatchObject({ state: 'refreshed', ttlMs: 600_000 });
  });

  it('uses the default query when the user query is too short, and accepts ?query=', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ query: 'agent', skills: [], count: 0 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const app = hostApp(makeServices(makeRoot()));

    const res = await app.fetch(new Request('http://localhost/api/skill-market/search?query=g&limit=5'));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith('https://skills.sh/api/search?q=agent&limit=5&offset=0', expect.anything());
    expect(json.catalog.query).toBe('agent');
    expect(json.catalog.defaultedQuery).toBe(true);
  });

  it('serves a fresh cache hit without refetching and falls back to stale data when a forced refresh fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        query: 'browser',
        skills: [{ id: 'vercel-labs/agent-browser/agent-browser', skillId: 'agent-browser', name: 'agent-browser', installs: 453923, source: 'vercel-labs/agent-browser' }],
        count: 1,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const app = hostApp(makeServices(makeRoot()));

    const first = await app.fetch(new Request('http://localhost/api/skill-market/search?q=browser&limit=5'));
    expect(first.status).toBe(200);
    const cached = await app.fetch(new Request('http://localhost/api/skill-market/search?q=browser&limit=5'));
    expect((await cached.json()).cache.state).toBe('fresh');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = await app.fetch(new Request('http://localhost/api/skill-market/search?q=browser&limit=5&refresh=1'));
    const json = await second.json();
    expect(second.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(json.cache.state).toBe('stale');
    expect(json.catalog.skills).toEqual([
      expect.objectContaining({ skillId: 'agent-browser', installCommand: 'npx skills add vercel-labs/agent-browser --skill agent-browser' }),
    ]);
  });

  it('answers 500 with an actionable message when skills.sh fails and nothing is cached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('down', { status: 502 })));
    const app = hostApp(makeServices(makeRoot()));
    const res = await app.fetch(new Request('http://localhost/api/skill-market/search?q=nothing-cached'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to fetch skills.sh search index: 502' });
  });

  it('reports a timeout as its own message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    const app = hostApp(makeServices(makeRoot()));
    const res = await app.fetch(new Request('http://localhost/api/skill-market/search?q=slow-query'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Timed out fetching skills.sh search index.' });
  });
});

describe('POST /api/im/webhook/feishu', () => {
  const readyFeishu = {
    app_id: 'cli_xxx',
    app_secret: 'secret',
    conversation: { enabled: true, encrypt_key: 'encrypt', public_base_url: 'https://mindos.example.com' },
  };

  function writeImConfig(home: string, providers: Record<string, unknown>) {
    mkdirSync(join(home, '.mindos'), { recursive: true });
    writeFileSync(join(home, '.mindos', 'im.json'), JSON.stringify({ providers }), 'utf-8');
  }

  it('answers 503 when Feishu is not configured, before reading the body', async () => {
    const dispatchFeishuWebhook = vi.fn();
    const root = makeRoot();
    const services = makeServices(root);
    const app = hostApp({ ...services, channels: { ...services.channels, dispatchFeishuWebhook } });
    const res = await app.fetch(post('/api/im/webhook/feishu', '{broken'));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Feishu is not configured' });
    expect(dispatchFeishuWebhook).not.toHaveBeenCalled();
  });

  it('hands the stored config, body and lower-cased headers to the host dispatcher and relays its status', async () => {
    const root = makeRoot();
    writeImConfig(root, { feishu: readyFeishu });
    const dispatchFeishuWebhook = vi.fn().mockResolvedValue({ status: 200, body: { challenge: 'challenge-token' } });
    const services = makeServices(root);
    const app = hostApp({ ...services, channels: { ...services.channels, dispatchFeishuWebhook } });

    const res = await app.fetch(post('/api/im/webhook/feishu', { challenge: 'challenge-token' }, { 'X-Lark-Request-Timestamp': '1' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ challenge: 'challenge-token' });
    expect(dispatchFeishuWebhook).toHaveBeenCalledWith({
      config: expect.objectContaining({ app_id: 'cli_xxx' }),
      body: { challenge: 'challenge-token' },
      headers: expect.objectContaining({ 'content-type': 'application/json', 'x-lark-request-timestamp': '1' }),
    });
  });

  it('relays a 401 from the dispatcher for a bad signature', async () => {
    const root = makeRoot();
    writeImConfig(root, { feishu: readyFeishu });
    const services = makeServices(root);
    const app = hostApp({ ...services, channels: { ...services.channels, dispatchFeishuWebhook: async () => ({ status: 401, body: { ok: false, error: 'Invalid Feishu webhook signature or payload.' } }) } });
    const res = await app.fetch(post('/api/im/webhook/feishu', { encrypt: 'tampered' }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: 'Invalid Feishu webhook signature or payload.' });
  });

  it('answers 500 with the error message when the dispatcher throws or the body is not JSON', async () => {
    const root = makeRoot();
    writeImConfig(root, { feishu: readyFeishu });
    const services = makeServices(root);
    const app = hostApp({ ...services, channels: { ...services.channels, dispatchFeishuWebhook: async () => { throw new Error('sdk exploded'); } } });
    const thrown = await app.fetch(post('/api/im/webhook/feishu', { event: {} }));
    expect(thrown.status).toBe(500);
    expect(await thrown.json()).toEqual({ error: 'sdk exploded' });

    const invalid = await app.fetch(post('/api/im/webhook/feishu', '{broken'));
    expect(invalid.status).toBe(500);
    expect((await invalid.json()).error).toEqual(expect.any(String));
  });

  it('answers 501 capability_unavailable on a Product Server without an IM dispatcher', async () => {
    const root = makeRoot();
    writeImConfig(root, { feishu: readyFeishu });
    const app = hostApp(makeServices(root));
    const res = await app.fetch(post('/api/im/webhook/feishu', { challenge: 'abc' }));
    expect(res.status).toBe(501);
    expect(await res.json()).toMatchObject({ code: 'capability_unavailable', error: expect.stringMatching(/Feishu/) });
  });
});

describe('POST /api/im/feishu/long-connection/event', () => {
  it('passes the SDK event to the host handler and returns its result', async () => {
    const handleFeishuMessageEvent = vi.fn().mockResolvedValue({ ok: true, queued: true, reason: 'direct_message' });
    const services = makeServices(makeRoot());
    const app = hostApp({ ...services, channels: { ...services.channels, handleFeishuMessageEvent } });
    const event = { message: { chat_id: 'oc_1', message_id: 'om_1', chat_type: 'p2p', content: '{"text":"hi"}' }, sender: { sender_id: { open_id: 'ou_1' } } };

    const res = await app.fetch(post('/api/im/feishu/long-connection/event', event));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, queued: true, reason: 'direct_message' });
    expect(handleFeishuMessageEvent).toHaveBeenCalledWith(event);
  });

  it('answers 500 with ok:false when the handler throws or the body is not JSON', async () => {
    const services = makeServices(makeRoot());
    const app = hostApp({ ...services, channels: { ...services.channels, handleFeishuMessageEvent: async () => { throw new Error('queue full'); } } });
    const thrown = await app.fetch(post('/api/im/feishu/long-connection/event', {}));
    expect(thrown.status).toBe(500);
    expect(await thrown.json()).toEqual({ ok: false, error: 'queue full' });

    const invalid = await app.fetch(post('/api/im/feishu/long-connection/event', '{broken'));
    expect(invalid.status).toBe(500);
    expect(await invalid.json()).toMatchObject({ ok: false });
  });

  it('answers 501 capability_unavailable on a Product Server without an IM event handler', async () => {
    const app = hostApp(makeServices(makeRoot()));
    const res = await app.fetch(post('/api/im/feishu/long-connection/event', { message: {} }));
    expect(res.status).toBe(501);
    expect(await res.json()).toMatchObject({ ok: false, code: 'capability_unavailable' });
  });
});
