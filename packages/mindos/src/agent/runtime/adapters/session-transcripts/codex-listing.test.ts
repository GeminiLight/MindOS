import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codexHeaderBytesReadForTests, listCodexSessions, resetCodexHeaderCacheForTests } from './adapters/codex.js';

/**
 * The thread list only needs each rollout's header (session meta and the first
 * question), and a user can have hundreds of rollouts (1.5 GB on the machine
 * this was measured on, ~7 s to list by reading every file). Listing therefore
 * pages by file modification time and reads only the header of the files on
 * the requested page.
 */

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'mindos-codex-listing-')); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

function rollout(id: string, cwd: string, prompt: string, minute: number, options: { zst?: boolean; tail?: string } = {}): void {
  const dir = join(home, '.codex', 'sessions', '2026', '11', '10');
  mkdirSync(dir, { recursive: true });
  const at = new Date(Date.UTC(2026, 10, 10, 0, minute)).toISOString();
  const text = [
    { type: 'session_meta', timestamp: at, payload: { id, session_id: id, timestamp: at, cwd } },
    { type: 'response_item', timestamp: at, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] } },
    { type: 'response_item', timestamp: at, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n' + (options.tail ?? '');
  const file = join(dir, `rollout-2026-11-10T00-${String(minute).padStart(2, '0')}-00-${id}.jsonl${options.zst ? '.zst' : ''}`);
  writeFileSync(file, options.zst ? zstdCompressSync(Buffer.from(text)) : text);
  const when = new Date(Date.UTC(2026, 10, 10, 0, minute));
  utimesSync(file, when, when);
}

const ids = (records: Array<{ id: string }>) => records.map((r) => r.id);

describe('listing Codex sessions for the thread list', () => {
  it('lists newest first by file modification time and pages with offset', async () => {
    for (let i = 0; i < 5; i++) rollout(`s${i}`, '/work', `question ${i}`, i);

    expect(ids(await listCodexSessions({ runtimeId: 'codex', homeDir: home, metadataOnly: true, limit: 2 }))).toEqual(['s4', 's3']);
    expect(ids(await listCodexSessions({ runtimeId: 'codex', homeDir: home, metadataOnly: true, limit: 2, offset: 2 }))).toEqual(['s2', 's1']);
    expect(ids(await listCodexSessions({ runtimeId: 'codex', homeDir: home, metadataOnly: true, limit: 2, offset: 4 }))).toEqual(['s0']);
  });

  it('titles each session from its first question without reading the rest of the file', async () => {
    rollout('big', '/work', 'the real question', 1, { tail: `${'{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"x"}]}}\n'.repeat(20_000)}not json at the very end` });
    const [record] = await listCodexSessions({ runtimeId: 'codex', homeDir: home, metadataOnly: true, limit: 10 });
    expect(record).toMatchObject({ id: 'big', title: 'the real question', cwd: '/work' });
    expect(record.turns).toBeUndefined();
  });

  it('lists a large rollout by reading only its header, not the whole file', async () => {
    const line = '{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"' + 'y'.repeat(400) + '"}]}}\n';
    rollout('huge', '/work', 'question', 1, { tail: line.repeat(40_000) });
    const size = statSync(join(home, '.codex', 'sessions')).isDirectory()
      ? rolloutSizes(join(home, '.codex', 'sessions'))
      : 0;
    resetCodexHeaderCacheForTests();

    const [record] = await listCodexSessions({ runtimeId: 'codex', homeDir: home, metadataOnly: true, limit: 10 });

    expect(record).toMatchObject({ id: 'huge', title: 'question' });
    // Bytes, not wall time: a timing comparison flakes on a loaded machine.
    // The reader stops after the header; one stream chunk (64 KiB) is plenty.
    expect(size).toBeGreaterThan(10_000_000);
    expect(codexHeaderBytesReadForTests()).toBeLessThan(256 * 1024);
  });

  it('reads compressed (.zst) rollouts the same way', async () => {
    rollout('zipped', '/work', 'compressed question', 1, { zst: true });
    expect(await listCodexSessions({ runtimeId: 'codex', homeDir: home, metadataOnly: true, limit: 10 }))
      .toEqual([expect.objectContaining({ id: 'zipped', title: 'compressed question' })]);
  });

  it('lists a session once when Codex left several copies of it (resume, fork, archive)', async () => {
    rollout('dup', '/work', 'first copy', 1);
    const dir = join(home, '.codex', 'archived_sessions');
    mkdirSync(dir, { recursive: true });
    const at = new Date(Date.UTC(2026, 10, 10)).toISOString();
    writeFileSync(join(dir, 'rollout-2026-11-09T00-00-00-dup.jsonl'), JSON.stringify({ type: 'session_meta', timestamp: at, payload: { id: 'dup', session_id: 'dup', cwd: '/work' } }) + '\n');
    expect(ids(await listCodexSessions({ runtimeId: 'codex', homeDir: home, metadataOnly: true, limit: 10 }))).toEqual(['dup']);
  });

  it('filters by project and by search text before paging', async () => {
    rollout('a1', '/work/a', 'deploy 预算', 1);
    rollout('b1', '/work/b', 'deploy 预算', 2);
    rollout('a2', '/work/a', 'unrelated', 3);
    expect(ids(await listCodexSessions({ runtimeId: 'codex', homeDir: home, metadataOnly: true, limit: 10, cwd: '/work/a' }))).toEqual(['a2', 'a1']);
    expect(ids(await listCodexSessions({ runtimeId: 'codex', homeDir: home, metadataOnly: true, limit: 10, query: '预算' }))).toEqual(['b1', 'a1']);
  });

  it('skips an unreadable rollout instead of failing the whole list', async () => {
    rollout('good', '/work', 'fine', 2);
    const dir = join(home, '.codex', 'sessions', '2026', '11', '10');
    writeFileSync(join(dir, 'rollout-2026-11-10T00-01-00-bad.jsonl.zst'), 'not zstd at all');
    expect(ids(await listCodexSessions({ runtimeId: 'codex', homeDir: home, metadataOnly: true, limit: 10 }))).toEqual(['good']);
  });
});

function rolloutSizes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? rolloutSizes(path) : statSync(path).size;
  }
  return total;
}
