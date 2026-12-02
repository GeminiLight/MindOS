import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readHistorySessionsForAgreements } from '@/lib/server/echo-history-sessions';

const DAY = 86_400_000;
const now = new Date('2026-11-09T12:00:00.000Z');
const homes: string[] = [];

async function makeHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mindos-echo-history-'));
  homes.push(dir);
  return dir;
}

async function claudeSession(home: string, id: string, text: string, ageDays = 1, project = '-work-repo') {
  const dir = join(home, '.claude', 'projects', project);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  const at = new Date(now.getTime() - ageDays * DAY);
  await writeFile(file, [
    JSON.stringify({ type: 'user', sessionId: id, cwd: '/work/repo', timestamp: at.toISOString(), message: { role: 'user', content: text } }),
    JSON.stringify({ type: 'assistant', sessionId: id, cwd: '/work/repo', timestamp: at.toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
  ].join('\n'));
  await utimes(file, at, at);
}

async function codexSession(home: string, id: string, text: string, ageDays = 1) {
  const dir = join(home, '.codex', 'sessions', '2026', '11', '08');
  await mkdir(dir, { recursive: true });
  const file = join(dir, `rollout-2026-11-08T10-00-00-${id}.jsonl`);
  const at = new Date(now.getTime() - ageDays * DAY);
  await writeFile(file, [
    JSON.stringify({ type: 'session_meta', payload: { id, session_id: id, cwd: '/work/repo', timestamp: at.toISOString() } }),
    JSON.stringify({ type: 'response_item', timestamp: at.toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }),
  ].join('\n'));
  await utimes(file, at, at);
}

describe('history sessions for agreement detection', () => {
  afterEach(async () => {
    await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('reads sessions from both Claude Code and Codex in the generator shape', async () => {
    const home = await makeHome();
    await claudeSession(home, 'claude-1', '以后都用 pnpm');
    await codexSession(home, '01a0bbbb-0000-7000-8000-000000000001', '默认就跑一次吧');

    const sessions = await readHistorySessionsForAgreements({ now, homeDir: home });
    const byRuntime = Object.fromEntries(sessions.map((s) => [s.defaultAgentRuntime.name, s]));

    expect(Object.keys(byRuntime).sort()).toEqual(['Claude Code', 'Codex']);
    expect(byRuntime['Claude Code'].messages[0]).toEqual({ role: 'user', content: '以后都用 pnpm' });
    expect(byRuntime.Codex.messages[0]).toEqual({ role: 'user', content: '默认就跑一次吧' });
    expect(typeof byRuntime.Codex.updatedAt).toBe('number');
  });

  it('namespaces ids by source so two stores cannot collide', async () => {
    const home = await makeHome();
    await claudeSession(home, 'same-id', 'a');
    await codexSession(home, 'same-id', 'b');

    const ids = (await readHistorySessionsForAgreements({ now, homeDir: home })).map((s) => s.id).sort();

    expect(ids).toEqual(['claude-code:same-id', 'codex:same-id']);
  });

  it('only looks back across the requested window', async () => {
    const home = await makeHome();
    await claudeSession(home, 'recent', 'recent', 5);
    await claudeSession(home, 'ancient', 'ancient', 90);

    const ids = (await readHistorySessionsForAgreements({ now, homeDir: home, windowDays: 30 })).map((s) => s.id);

    expect(ids).toEqual(['claude-code:recent']);
  });

  it('bounds what one flooding project can contribute', async () => {
    const home = await makeHome();
    for (let i = 0; i < 6; i += 1) await claudeSession(home, `batch-${i}`, 'x', 1 + i / 100, '-tmp-batch');
    await claudeSession(home, 'human', '以后都用 pnpm', 2);

    const ids = (await readHistorySessionsForAgreements({ now, homeDir: home, maxSessionsPerProject: 2 })).map((s) => s.id);

    expect(ids).toContain('claude-code:human');
    expect(ids.filter((id) => id.includes('batch'))).toHaveLength(2);
  });

  it('returns nothing for a machine with no agent history', async () => {
    expect(await readHistorySessionsForAgreements({ now, homeDir: await makeHome() })).toEqual([]);
  });

  it('keeps the other stores when one adapter fails', async () => {
    const home = await makeHome();
    await codexSession(home, '01a0bbbb-0000-7000-8000-000000000002', '默认就跑一次吧');
    const { listRuntimeSessionTranscripts: real } = await import('@geminilight/mindos/agent/runtime/adapters');
    const listSessions: typeof real = async (options) => {
      if (options.runtimeId === 'claude-code') throw new Error('EACCES: permission denied');
      return real(options);
    };

    const sessions = await readHistorySessionsForAgreements({ now, homeDir: home, listSessions });

    expect(sessions.map((s) => s.defaultAgentRuntime.name)).toEqual(['Codex']);
  });

  it('drops sessions with no messages rather than passing empty shells on', async () => {
    const home = await makeHome();
    const dir = join(home, '.claude', 'projects', '-work-repo');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'empty.jsonl'), JSON.stringify({ type: 'summary', summary: 'x' }));

    expect(await readHistorySessionsForAgreements({ now, homeDir: home })).toEqual([]);
  });
});

describe('history home resolution', () => {
  afterEach(async () => {
    await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('reads the configured home, never the real one, when no homeDir is passed', async () => {
    // Guards the leak this seam exists for: route tests triggering generation
    // were reading the developer's actual agent transcripts.
    const { setAgentHistoryHomeForTests } = await import('@/lib/server/echo-history-sessions');
    const home = await makeHome();
    await claudeSession(home, 'seam-session', '以后都用 pnpm');
    const previous = setAgentHistoryHomeForTests(() => home);
    try {
      const ids = (await readHistorySessionsForAgreements({ now })).map((s) => s.id);
      expect(ids).toEqual(['claude-code:seam-session']);
    } finally {
      setAgentHistoryHomeForTests(previous);
    }
  });
});
