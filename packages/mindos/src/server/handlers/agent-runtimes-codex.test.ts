import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  codexModelsFromConfigOptions,
  handleCodexModelsGet,
  handleCodexThreadArchivePost,
  handleCodexThreadForkPost,
  handleCodexThreadGet,
  handleCodexThreadsGet,
  handleCodexThreadUnarchivePost,
  resetCodexModelCacheForTest,
  type CodexThreadManagerServices,
} from './agent-runtimes-codex.js';

/**
 * Codex threads are read from Codex's own rollout files (no process), fork
 * and models go through codex-acp, and archive is a MindOS-side marker.
 */

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'mindos-codex-routes-')); resetCodexModelCacheForTest(); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

function writeRollout(id: string, cwd: string, prompt: string, minute: number): void {
  const dir = join(home, '.codex', 'sessions', '2026', '11', '10');
  mkdirSync(dir, { recursive: true });
  const at = (s: number) => new Date(Date.UTC(2026, 10, 10, 0, minute, s)).toISOString();
  const lines = [
    { type: 'session_meta', timestamp: at(0), payload: { id, session_id: id, timestamp: at(0), cwd, originator: 'codex_cli_rs' } },
    { type: 'response_item', timestamp: at(1), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] } },
    { type: 'response_item', timestamp: at(2), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer to ${prompt}` }] } },
  ];
  writeFileSync(join(dir, `rollout-2026-11-10T00-${String(minute).padStart(2, '0')}-00-${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

const body = <T>(res: { body: unknown }) => res.body as T;
const services = (extra: Partial<CodexThreadManagerServices> = {}): CodexThreadManagerServices => ({ homeDir: home, ...extra });

describe('listing Codex threads', () => {
  it('lists threads from the rollout files, newest first, scoped to a project', async () => {
    writeRollout('t-a1', '/work/a', 'first in a', 1);
    writeRollout('t-a2', '/work/a', 'second in a', 2);
    writeRollout('t-b1', '/work/b', 'in b', 3);

    const res = await handleCodexThreadsGet(new URLSearchParams({ cwd: '/work/a' }), services());

    expect(res.status).toBe(200);
    expect(body<{ data: Array<{ id: string; archived: boolean }> }>(res).data.map((t) => t.id)).toEqual(['t-a2', 't-a1']);
    expect(body<{ data: Array<{ archived: boolean }> }>(res).data.every((t) => t.archived === false)).toBe(true);
  });

  it('pages with a cursor until every thread has been seen exactly once', async () => {
    for (let i = 0; i < 7; i++) writeRollout(`t-${i}`, '/work', `prompt ${i}`, i);
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const params = new URLSearchParams({ limit: '3' });
      if (cursor) params.set('cursor', cursor);
      const res = await handleCodexThreadsGet(params, services());
      const page = body<{ data: Array<{ id: string }>; nextCursor: string | null }>(res);
      ids.push(...page.data.map((t) => t.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(ids).toHaveLength(7);
    expect(new Set(ids).size).toBe(7);
  });

  it('keeps archived threads out of the default list and shows only them with archived=1', async () => {
    writeRollout('keep', '/work', 'keep me', 1);
    writeRollout('hide', '/work', 'hide me', 2);
    await handleCodexThreadArchivePost('hide', services());

    const active = body<{ data: Array<{ id: string }> }>(await handleCodexThreadsGet(new URLSearchParams(), services()));
    const archived = body<{ data: Array<{ id: string; archived: boolean }> }>(await handleCodexThreadsGet(new URLSearchParams({ archived: '1' }), services()));

    expect(active.data.map((t) => t.id)).toEqual(['keep']);
    expect(archived.data).toEqual([expect.objectContaining({ id: 'hide', archived: true })]);
  });

  it('searches threads by their text', async () => {
    writeRollout('t1', '/work', 'deploy the 预算 report', 1);
    writeRollout('t2', '/work', 'unrelated', 2);
    const res = await handleCodexThreadsGet(new URLSearchParams({ searchTerm: '预算' }), services());
    expect(body<{ data: Array<{ id: string }> }>(res).data.map((t) => t.id)).toEqual(['t1']);
  });

  it('returns an empty list when Codex has never been used', async () => {
    const res = await handleCodexThreadsGet(new URLSearchParams(), services());
    expect(body(res)).toEqual({ data: [], nextCursor: null });
  });

  it('rejects an out-of-range limit and a malformed cursor', async () => {
    expect((await handleCodexThreadsGet(new URLSearchParams({ limit: '0' }), services())).status).toBe(400);
    expect((await handleCodexThreadsGet(new URLSearchParams({ cursor: '-2' }), services())).status).toBe(400);
  });
});

describe('reading one Codex thread', () => {
  it('returns its turns only when asked', async () => {
    writeRollout('t1', '/work', 'hello', 1);
    const plain = body<{ thread: { id: string; turns?: unknown[] } }>(await handleCodexThreadGet('t1', new URLSearchParams(), services()));
    const full = body<{ thread: { turns: Array<{ role: string; content: string }> } }>(await handleCodexThreadGet('t1', new URLSearchParams({ includeTurns: '1' }), services()));
    expect(plain.thread).toMatchObject({ id: 't1', cwd: '/work' });
    expect(plain.thread.turns).toBeUndefined();
    expect(full.thread.turns.map((t) => [t.role, t.content])).toEqual([['user', 'hello'], ['assistant', 'answer to hello']]);
  });

  it('answers 404 for a thread that does not exist, and 400 for a path-like id', async () => {
    expect((await handleCodexThreadGet('missing', new URLSearchParams(), services())).status).toBe(404);
    expect((await handleCodexThreadGet('../etc', new URLSearchParams(), services())).status).toBe(400);
  });
});

describe('archiving', () => {
  it('is a MindOS-side marker: Codex\'s own rollout file is untouched', async () => {
    writeRollout('t1', '/work', 'hello', 1);
    await handleCodexThreadArchivePost('t1', services());
    expect(existsSync(join(home, '.codex', 'sessions', '2026', '11', '10'))).toBe(true);
    expect(JSON.parse(readFileSync(join(home, '.mindos', 'codex-archived-threads.json'), 'utf8'))).toEqual({ threads: ['t1'] });

    const restored = await handleCodexThreadUnarchivePost('t1', services());
    expect(body<{ thread: { id: string; archived: boolean } }>(restored).thread).toMatchObject({ id: 't1', archived: false });
  });

  it('survives a corrupt marker file by treating it as empty', async () => {
    writeRollout('t1', '/work', 'hello', 1);
    mkdirSync(join(home, '.mindos'), { recursive: true });
    writeFileSync(join(home, '.mindos', 'codex-archived-threads.json'), 'not json');
    const res = await handleCodexThreadsGet(new URLSearchParams(), services());
    expect(body<{ data: Array<{ id: string }> }>(res).data.map((t) => t.id)).toEqual(['t1']);
  });
});

describe('forking', () => {
  it('forks through codex-acp in the thread\'s own directory and returns the new thread', async () => {
    const repo = join(home, 'repo');
    mkdirSync(repo);
    writeRollout('src', repo, 'original question', 1);
    const fake = {
      createSession: vi.fn(),
      forkSession: vi.fn(async () => ({ id: 'local-1', agentSessionId: 'forked-1' })),
      closeSession: vi.fn(async () => {}),
    };

    const res = await handleCodexThreadForkPost('src', {}, services({ acp: fake }));

    expect(res.status).toBe(200);
    expect(fake.forkSession).toHaveBeenCalledWith('codex-acp', 'src', expect.objectContaining({ cwd: repo }));
    expect(fake.closeSession).toHaveBeenCalledWith('local-1', { closeAgentSession: false });
    expect(body<{ thread: { id: string; cwd: string } }>(res).thread).toMatchObject({ id: 'forked-1', cwd: repo });
  });

  it('refuses with a clear message when the thread\'s directory no longer exists', async () => {
    writeRollout('src', join(home, 'deleted-project'), 'q', 1);
    const fake = { createSession: vi.fn(), forkSession: vi.fn(), closeSession: vi.fn() };
    const res = await handleCodexThreadForkPost('src', {}, services({ acp: fake }));
    expect(res.status).toBe(409);
    expect(body<{ error: string }>(res).error).toMatch(/no longer exists/);
    expect(fake.forkSession).not.toHaveBeenCalled();
  });

  it('reports a fork failure as an error instead of a fake thread', async () => {
    writeRollout('src', home, 'q', 1);
    const fake = { createSession: vi.fn(), forkSession: vi.fn(async () => { throw new Error('Agent codex-acp does not support session/fork'); }), closeSession: vi.fn() };
    const res = await handleCodexThreadForkPost('src', {}, services({ acp: fake }));
    expect(res.status).toBe(500);
  });
});

describe('the Codex model list', () => {
  const configOptions = [
    { configId: 'model', category: 'model', currentValue: 'gpt-6.1-sol', options: [{ id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }, { id: 'gpt-6-luna', label: 'GPT-6 Luna' }] },
    { configId: 'reasoning_effort', category: 'thought_level', currentValue: 'medium', options: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] },
  ];

  it('maps codex-acp config options to one capability per model', () => {
    const { data } = codexModelsFromConfigOptions(configOptions);
    expect(data.map((m) => [m.id, m.isDefault])).toEqual([['gpt-6.1-sol', true], ['gpt-6-luna', false]]);
    expect(data[0].supportedReasoningEfforts.map((e) => e.reasoningEffort)).toEqual(['low', 'medium', 'high']);
    expect(data[0].defaultReasoningEffort).toBe('medium');
  });

  it('opens a read-only session to read them, closes it, and caches the answer', async () => {
    const fake = {
      createSession: vi.fn(async () => ({ id: 'local-m', configOptions })),
      forkSession: vi.fn(),
      closeSession: vi.fn(async () => {}),
    };
    const first = await handleCodexModelsGet(services({ acp: fake }));
    await handleCodexModelsGet(services({ acp: fake }));

    expect(body<{ data: unknown[] }>(first).data).toHaveLength(2);
    expect(fake.createSession).toHaveBeenCalledTimes(1);
    expect(fake.createSession).toHaveBeenCalledWith('codex-acp', expect.objectContaining({ permissionMode: 'readonly' }));
    expect(fake.closeSession).toHaveBeenCalledWith('local-m', { closeAgentSession: true });
  });

  it('returns an empty list when the agent declares no model option', () => {
    expect(codexModelsFromConfigOptions([])).toEqual({ data: [], nextCursor: null });
  });
});
