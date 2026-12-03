import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMindosApp } from '../app.js';
import { createDefaultMindosHttpServices } from '../services.js';
import type { MindosRuntimeSettings } from '../runtime.js';
import { extractBranchStory, type ReplaySource } from '../../knowledge/branch-replay/index.js';

// Ported from packages/web/__tests__/api/echo-replays.test.ts and
// echo-experiences.test.ts when the routes moved into the shared route table.

const mocks = vi.hoisted(() => ({ list: vi.fn(), page: vi.fn(), read: vi.fn(), saved: vi.fn(), save: vi.fn() }));
vi.mock('../../agent/runtime/adapters/replay-sources.js', () => ({
  listReplaySources: mocks.list,
  listReplaySourcePage: mocks.page,
  readReplaySource: mocks.read,
}));
vi.mock('../../knowledge/branch-replay/store.js', () => ({
  listBranchStories: (homeDir?: string) => mocks.saved(homeDir),
  readBranchStory: (id: string, homeDir?: string) => mocks.saved(homeDir).find((story: { id: string }) => story.id === id) || null,
  saveBranchStory: mocks.save,
}));

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()?.(); });

function makeApp(settings: Partial<MindosRuntimeSettings> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mindos-echo-replays-'));
  const services = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => ({ mindRoot: root, ...settings }) });
  cleanups.push(() => { services.dispose?.(); rmSync(root, { recursive: true, force: true }); });
  const app = createMindosApp({ services, auth: 'host', staticFallback: false });
  return { root, fetch: (request: Request) => Promise.resolve(app.fetch(request)) };
}

const source = { id: 'one', runtime: 'codex', title: '产品选择', messages: [
  { id: 'm0', role: 'user', text: '请帮我思考如何设计我们的产品。' },
  { id: 'm1', role: 'assistant', text: '我们可以从工作台重新设计开始，重新安排导航与内容组织。' },
  { id: 'm2', role: 'user', text: '不要改变那么多，保留原来的文件树，在现有布局继续优化。' },
  { id: 'm3', role: 'assistant', text: '我们会保留原来的文件树和内容布局，只把来源与后续工作连接起来。' },
] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockResolvedValue([]);
  mocks.page.mockResolvedValue({ sources: [], nextCursor: null });
  mocks.saved.mockReturnValue([]);
  mocks.read.mockResolvedValue(source);
});

const replayPost = (body: unknown, init: RequestInit = {}) =>
  new Request('http://localhost/api/echo/replays', { method: 'POST', body: JSON.stringify(body), ...init });

describe('Echo replay owner API', () => {
  it('keeps a previously curated story when the same source is imported again', async () => {
    const { fetch, root } = makeApp();
    const value = extractBranchStory(source as ReplaySource)!; mocks.saved.mockReturnValue([value]);
    const res = await fetch(replayPost({ runtime: 'codex', sessionId: 'one' }));
    expect(res.status).toBe(200); expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
    expect((await res.json()).story.fingerprint).toBe(value.fingerprint);
    // Saved stories are read from the host home, never the process home.
    expect(mocks.saved).toHaveBeenCalledWith(root);
  });
  it('does not read or save a session after the request is cancelled', async () => {
    const { fetch } = makeApp();
    const controller = new AbortController(); controller.abort();
    const res = await fetch(replayPost({ runtime: 'codex', sessionId: 'one' }, { signal: controller.signal }));
    expect(res.status).toBe(499); expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
  });
  it('returns private no-store data and separates source failures from an empty list', async () => {
    const { fetch } = makeApp();
    mocks.list.mockRejectedValueOnce(new Error('permission denied'));
    const res = await fetch(new Request('http://localhost/api/echo/replays'));
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    const body = await res.json(); expect(body.sourceErrors).toHaveLength(1); expect(body.stories).toEqual([]);
  });
  it('extracts a source-grounded story and saves it locally', async () => {
    const { fetch, root } = makeApp();
    const res = await fetch(replayPost({ runtime: 'codex', sessionId: 'one' }));
    expect(res.status).toBe(200); const body = await res.json(); expect(body.story.scenes).toHaveLength(1); expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save.mock.calls[0]![1]).toBe(root);
  });
  it('rejects invalid requests without reading a session', async () => {
    const { fetch } = makeApp();
    const res = await fetch(replayPost({ runtime: 'codex', sessionId: '../secret' }));
    expect(res.status).toBe(400); expect(mocks.read).not.toHaveBeenCalled();
  });
  it('does not save a supplied draft with invented evidence', async () => {
    const { fetch } = makeApp();
    const draft = { title: '假的', summary: '假的', scenes: [] };
    const res = await fetch(replayPost({ runtime: 'codex', sessionId: 'one', draft }));
    expect(res.status).toBe(422); expect(mocks.save).not.toHaveBeenCalled();
  });
  it('reports no suitable decision and retains original-source access', async () => {
    const { fetch } = makeApp();
    mocks.read.mockResolvedValue({ ...source, messages: [source.messages[0]] });
    const res = await fetch(replayPost({ runtime: 'codex', sessionId: 'one' }));
    expect(res.status).toBe(422); expect(mocks.save).not.toHaveBeenCalled();
  });
});

const experiencesPost = (body: unknown) => new Request('http://localhost/api/echo/experiences', { method: 'POST', body: JSON.stringify(body) });

describe('project experiences', () => {
  it('pages both sources independently and preserves a working runtime when another fails', async () => {
    const { fetch } = makeApp();
    mocks.page.mockImplementation(({ runtime }) => runtime === 'claude' ? Promise.reject(new Error('unreadable')) : Promise.resolve({ sources: [{ id: 'one', runtime: 'codex' }], nextCursor: '50' }));
    const res = await fetch(new Request('http://localhost/api/echo/experiences'));
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    expect(await res.json()).toMatchObject({ sources: [{ id: 'one' }], cursors: { codex: '50', claude: null }, sourceErrors: [{ runtime: 'claude' }] });
  });
  it('does not read transcripts until a bounded, valid batch is requested', async () => {
    const { fetch } = makeApp();
    expect((await fetch(experiencesPost({ sources: [] }))).status).toBe(400);
    expect((await fetch(experiencesPost({ sources: Array(9).fill({ runtime: 'codex', id: 'one' }) }))).status).toBe(400);
    expect((await fetch(experiencesPost({ sources: [{ runtime: 'codex', id: '../secret' }] }))).status).toBe(400);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it('separates no decision from read failure without failing the complete project', async () => {
    const { fetch } = makeApp();
    mocks.read.mockImplementation((runtime, id) => id === 'bad' ? Promise.reject(new Error('missing')) : Promise.resolve({ id, runtime, title: '普通记录', messages: [] }));
    const res = await fetch(experiencesPost({ sources: [{ runtime: 'claude', id: 'empty' }, { runtime: 'codex', id: 'bad' }] }));
    expect(await res.json()).toMatchObject({ episodes: [{ status: 'no-decisions' }, { status: 'unavailable' }] });
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('does not allow a rejected owner boundary to scan the user machine', async () => {
    // A configured Web password without an owner session cookie is a real rejection.
    const { fetch } = makeApp({ webPassword: 'x' });
    expect((await fetch(new Request('http://localhost/api/echo/experiences'))).status).toBe(401);
    expect((await fetch(experiencesPost({ sources: [{ runtime: 'codex', id: 'one' }] }))).status).toBe(401);
    expect(mocks.page).not.toHaveBeenCalled(); expect(mocks.read).not.toHaveBeenCalled();
  });
});
