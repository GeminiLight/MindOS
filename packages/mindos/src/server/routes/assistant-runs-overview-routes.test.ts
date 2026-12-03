import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMindosApp } from '../app.js';
import { createStandaloneAgentTurnStream } from '../agent-turn-service.js';
import { flushAllCapsuleWrites } from '../../agent/capsules/store.js';
import { createDefaultMindosHttpServices, type MindosHttpServices } from '../services.js';
import type { MindosRuntimeSettings } from '../runtime.js';

/**
 * Product Server parity for the last three Web-only endpoints
 * (spec-product-server-route-parity): `POST /api/assistant-runs`,
 * `POST /api/space-overview` and `POST /api/tree-version`. Every request runs
 * against the default Product Server services, the assembly an npm install serves.
 */

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  await flushAllCapsuleWrites();
  while (cleanups.length) await cleanups.pop()?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'mindos-assistant-runs-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function seed(root: string, relativePath: string, content: string): string {
  const file = join(root, relativePath);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, 'utf-8');
  return file;
}

const CONFIGURED_AI = {
  activeProvider: 'p_fixture',
  providers: [{ id: 'p_fixture', name: 'Fixture', protocol: 'openai', apiKey: 'sk-test', model: 'fixture-model', baseUrl: 'http://127.0.0.1:9/v1' }],
};

function makeServices(root: string, settings: Partial<MindosRuntimeSettings> = {}, extra: Partial<MindosHttpServices> = {}): MindosHttpServices {
  const services = createDefaultMindosHttpServices({
    homeDir: root,
    readSettings: () => ({ mindRoot: root, ...settings }),
  });
  cleanups.push(() => services.dispose?.());
  return Object.assign(services, extra);
}

function makeApp(services: MindosHttpServices) {
  return createMindosApp({ services, auth: 'host', staticFallback: false });
}

function post(app: ReturnType<typeof makeApp>, path: string, body?: unknown) {
  return app.fetch(new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  }));
}

/** A fake pi runtime so the Product Server turn runs end to end without a model. */
function fakeRuntime() {
  let listener: ((event: unknown) => void) | undefined;
  return vi.fn(async (options: { turnPrompt?: string; permissionMode?: string }) => ({
    session: {
      subscribe(fn: (event: unknown) => void) { listener = fn; return () => { listener = undefined; }; },
      prompt: async () => { listener?.({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'organized' } }); },
      abort: vi.fn(), dispose: vi.fn(), steer: vi.fn(),
    },
    turnPrompt: options.turnPrompt, agentRunContextResource: {}, model: {}, modelName: 'fake', provider: 'fake', apiKey: 'fake', lastUserContent: 'hello', extensionLoadErrors: [],
  } as never));
}

function assistantRunsApp(root: string) {
  const createRuntime = fakeRuntime();
  const services = makeServices(root);
  // The default services build the same stream; only the pi runtime is faked.
  services.agentTurnStream = (body, extras) => createStandaloneAgentTurnStream({
    mindRoot: root, homeDir: root, readSettings: () => ({ mindRoot: root }), createRuntime: createRuntime as never,
  })(body, extras);
  return { app: makeApp(services), createRuntime };
}

describe('POST /api/assistant-runs on the Product Server', () => {
  it('runs a built-in Inbox Organizer turn that has no assistant file', async () => {
    const root = makeRoot();
    const { app, createRuntime } = assistantRunsApp(root);
    const response = await post(app, '/api/assistant-runs', {
      assistantId: 'inbox-organizer',
      messages: [{ role: 'user', content: 'Organize this Inbox item.' }],
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const text = await response.text();
    expect(text).toContain('organized');
    expect(text).not.toContain('Assistant not found');
    expect(createRuntime).toHaveBeenCalledOnce();
    const options = createRuntime.mock.calls[0]?.[0] as { turnPrompt?: string; permissionMode?: string };
    // The registry grants Inbox Organizer `ask`, which is the run's default permission.
    expect(options.permissionMode).toBe('ask');
    expect(JSON.stringify(options)).toContain('Review staged Inbox material');
  });

  it('runs Dreaming without messages by building the dreaming tool prompt', async () => {
    const root = makeRoot();
    const { app, createRuntime } = assistantRunsApp(root);
    const response = await post(app, '/api/assistant-runs', { assistantId: 'dreaming', dryRun: true, context: { space: 'Projects' } });
    expect(response.status).toBe(200);
    await response.text();
    const options = createRuntime.mock.calls[0]?.[0] as { turnPrompt?: string };
    expect(options.turnPrompt).toContain('space "Projects"');
    expect(options.turnPrompt).toContain('dryRun true');
  });

  it('defaults a request-only custom assistant to read permission', async () => {
    const root = makeRoot();
    const { app, createRuntime } = assistantRunsApp(root);
    const response = await post(app, '/api/assistant-runs', {
      assistantId: 'daily-signal',
      messages: [{ role: 'user', content: 'Run this assistant.' }],
    });
    expect(response.status).toBe(200);
    await response.text();
    expect((createRuntime.mock.calls[0]?.[0] as { permissionMode?: string }).permissionMode).toBe('read');
  });

  it('runs a local assistant file with its own instructions (the request still defaults to read)', async () => {
    const root = makeRoot();
    seed(root, '.mindos/assistants/daily-signal.md', '---\nname: Daily Signal\npermissionMode: auto\n---\n\nWatch the signal feed.\n');
    const { app, createRuntime } = assistantRunsApp(root);
    const response = await post(app, '/api/assistant-runs', {
      assistantId: 'daily-signal',
      messages: [{ role: 'user', content: 'Run this assistant.' }],
    });
    expect(response.status).toBe(200);
    await response.text();
    const options = createRuntime.mock.calls[0]?.[0] as { permissionMode?: string };
    expect(JSON.stringify(options)).toContain('Watch the signal feed.');
    // Same as the Web route: an unregistered assistant's run defaults to read unless the request asks for more.
    expect(options.permissionMode).toBe('read');
  });

  it.each([
    [{ assistantId: '../dreaming' }, 'INVALID_ASSISTANT_ID'],
    ['{not json', 'INVALID_ASSISTANT_ID'],
    [{ assistantId: 'inbox-organizer' }, 'INVALID_MESSAGES'],
    [{ assistantId: 'dreaming', context: { space: '../Notes' } }, 'INVALID_SPACE'],
    [{ assistantId: 'daily-signal', messages: [{ role: 'user', content: 'x' }], runtimeOptions: { permissionMode: 'ask' } }, 'INVALID_RUNTIME_OPTIONS'],
    [{ assistantId: 'daily-signal', messages: [{ role: 'user', content: 'x' }], agentMode: 'yolo' }, 'INVALID_AGENT_MODE'],
    [{ assistantId: 'daily-signal', messages: [{ role: 'user', content: 'x' }], permissionMode: 'root' }, 'INVALID_PERMISSION_MODE'],
  ])('rejects %j with 400 %s before opening a runtime', async (body, code) => {
    const root = makeRoot();
    const { app, createRuntime } = assistantRunsApp(root);
    const response = await post(app, '/api/assistant-runs', body);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code, message: expect.any(String) } });
    expect(createRuntime).not.toHaveBeenCalled();
  });
});

describe('POST /api/space-overview on the Product Server', () => {
  it('rejects a body without a space', async () => {
    const root = makeRoot();
    const response = await post(makeApp(makeServices(root)), '/api/space-overview', {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'space field required' });
  });

  it('answers 401 no_api_key when no model is configured', async () => {
    const root = makeRoot();
    seed(root, 'Research/a.md', '# A');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const response = await post(makeApp(makeServices(root)), '/api/space-overview', { space: 'Research' });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: 'no_api_key' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('writes the generated README through the core model client', async () => {
    const root = makeRoot();
    seed(root, 'Research/paper.md', '# Paper\nFindings');
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: '# Research\nA summary.' } }] }));
    vi.stubGlobal('fetch', fetch);
    const response = await post(makeApp(makeServices(root, { ai: CONFIGURED_AI } as Partial<MindosRuntimeSettings>)), '/api/space-overview', { space: 'Research' });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.stats).toMatchObject({ spaceName: 'Research', fileCount: 1, mode: 'full' });
    expect(body.content).toContain('# Research');
    expect(readFileSync(join(root, 'Research/README.md'), 'utf-8')).toMatch(/<!-- mindos:compiled \S+ files:1 -->/);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('answers 400 no_files for an empty space and 400 llm_error when the provider fails', async () => {
    const root = makeRoot();
    mkdirSync(join(root, 'Empty'));
    seed(root, 'Research/paper.md', '# Paper');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })));
    const app = makeApp(makeServices(root, { ai: CONFIGURED_AI } as Partial<MindosRuntimeSettings>));
    const empty = await post(app, '/api/space-overview', { space: 'Empty' });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({ code: 'no_files' });
    const failed = await post(app, '/api/space-overview', { space: 'Research' });
    expect(failed.status).toBe(400);
    expect(await failed.json()).toMatchObject({ code: 'llm_error' });
  });

  it('returns the README unchanged when nothing changed since the last compile', async () => {
    const root = makeRoot();
    const paper = seed(root, 'Research/paper.md', '# Paper');
    const past = new Date(Date.now() - 60_000);
    utimesSync(paper, past, past);
    seed(root, 'Research/README.md', `# Research\n\n<!-- mindos:compiled ${new Date().toISOString()} files:1 -->\n`);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const response = await post(makeApp(makeServices(root, { ai: CONFIGURED_AI } as Partial<MindosRuntimeSettings>)), '/api/space-overview', { space: 'Research' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ unchanged: true, stats: { mode: 'unchanged' } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a space outside the mind root', async () => {
    const root = makeRoot();
    const response = await post(makeApp(makeServices(root, { ai: CONFIGURED_AI } as Partial<MindosRuntimeSettings>)), '/api/space-overview', { space: '../outside' });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });
});

describe('POST /api/tree-version on the Product Server', () => {
  it('invalidates the tree cache before answering with the tree version', async () => {
    const root = makeRoot();
    const services = makeServices(root);
    const invalidate = vi.spyOn(services, 'invalidateTreeCache');
    const getVersion = vi.spyOn(services, 'getTreeVersion');
    const response = await post(makeApp(services), '/api/tree-version');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ v: expect.any(Number) });
    // Once by the handler before reading the version (the app adds its post-write dirty flag after).
    expect(invalidate).toHaveBeenCalled();
    expect(invalidate.mock.invocationCallOrder[0]).toBeLessThan(getVersion.mock.invocationCallOrder.at(-1)!);
  });

  it('refreshes host caches through the knowledge-write hook (the Web host path)', async () => {
    const root = makeRoot();
    const onChanged = vi.fn();
    const services = makeServices(root, {}, { knowledgeWrites: { onChanged } });
    delete services.invalidateTreeCache;
    const response = await post(makeApp(services), '/api/tree-version');
    expect(response.status).toBe(200);
    expect(onChanged).toHaveBeenCalledWith({ treeChanged: true, paths: [] });
  });

  it('still answers when the host has no tree cache to invalidate', async () => {
    const root = makeRoot();
    const services = makeServices(root);
    delete services.invalidateTreeCache;
    const response = await post(makeApp(services), '/api/tree-version');
    expect(response.status).toBe(200);
  });
});
