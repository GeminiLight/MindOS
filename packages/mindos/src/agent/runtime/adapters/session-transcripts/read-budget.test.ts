import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listRuntimeSessionTranscripts } from './index.js';

/**
 * Read budget for scanning history.
 *
 * Mining past sessions means reading stores that grow without bound: the
 * machine this was built against had 5792 Claude Code transcripts (1GB), of
 * which 5776 came from one batch job writing into a single project directory.
 * Parsing all of them to keep a handful would make every Echo refresh scan a
 * gigabyte. These options let a caller say how far back and how many per
 * project, and the adapters decide that from file metadata before reading.
 */

const homes: string[] = [];
const DAY = 86_400_000;
const now = Date.now();

async function makeHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mindos-transcript-budget-'));
  homes.push(dir);
  return dir;
}

function claudeLine(sessionId: string, text: string): string {
  return JSON.stringify({
    type: 'user',
    sessionId,
    cwd: '/work/repo',
    timestamp: new Date(now).toISOString(),
    message: { role: 'user', content: text },
  });
}

async function claudeSession(home: string, project: string, id: string, ageDays: number): Promise<void> {
  const dir = join(home, '.claude', 'projects', project);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  await writeFile(file, claudeLine(id, `message from ${id}`));
  const at = new Date(now - ageDays * DAY);
  await utimes(file, at, at);
}

async function codexSession(home: string, id: string, ageDays: number): Promise<void> {
  const dir = join(home, '.codex', 'sessions', '2026', '11', '01');
  await mkdir(dir, { recursive: true });
  const file = join(dir, `rollout-2026-11-01T00-00-00-${id}.jsonl`);
  await writeFile(file, [
    JSON.stringify({ type: 'session_meta', payload: { id, session_id: id, cwd: '/work/repo', timestamp: new Date(now).toISOString() } }),
    JSON.stringify({ type: 'response_item', timestamp: new Date(now).toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `hi from ${id}` }] } }),
  ].join('\n'));
  const at = new Date(now - ageDays * DAY);
  await utimes(file, at, at);
}

describe('transcript read budget', () => {
  afterEach(async () => {
    await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  describe('updatedSince', () => {
    it('skips Claude Code sessions last written before the cutoff', async () => {
      const home = await makeHome();
      await claudeSession(home, '-work-repo', 'fresh', 1);
      await claudeSession(home, '-work-repo', 'stale', 40);

      const sessions = await listRuntimeSessionTranscripts({
        runtimeId: 'claude', homeDir: home, limit: 100, updatedSince: now - 30 * DAY,
      });

      expect(sessions.map((session) => session.id)).toEqual(['fresh']);
    });

    it('skips Codex rollouts last written before the cutoff', async () => {
      const home = await makeHome();
      await codexSession(home, '01a0aaaa-0000-7000-8000-000000000001', 1);
      await codexSession(home, '01a0aaaa-0000-7000-8000-000000000002', 40);

      const sessions = await listRuntimeSessionTranscripts({
        runtimeId: 'codex', homeDir: home, limit: 100, updatedSince: now - 30 * DAY,
      });

      expect(sessions.map((session) => session.id)).toEqual(['01a0aaaa-0000-7000-8000-000000000001']);
    });

    it('changes nothing when omitted', async () => {
      const home = await makeHome();
      await claudeSession(home, '-work-repo', 'fresh', 1);
      await claudeSession(home, '-work-repo', 'stale', 40);

      const sessions = await listRuntimeSessionTranscripts({ runtimeId: 'claude', homeDir: home, limit: 100 });

      expect(sessions).toHaveLength(2);
    });

    it('ignores a non-finite cutoff instead of dropping everything', async () => {
      const home = await makeHome();
      await claudeSession(home, '-work-repo', 'fresh', 1);

      const sessions = await listRuntimeSessionTranscripts({
        runtimeId: 'claude', homeDir: home, limit: 100, updatedSince: Number.NaN,
      });

      expect(sessions).toHaveLength(1);
    });
  });

  describe('maxSessionsPerProject', () => {
    it('keeps only the newest sessions of a project that floods the store', async () => {
      // A batch job writes thousands of sessions into one project directory;
      // a person's projects each hold a few. Capping per project keeps the
      // batch job from crowding real conversations out of a bounded read.
      const home = await makeHome();
      for (let i = 0; i < 6; i += 1) await claudeSession(home, '-tmp-batch-job', `batch-${i}`, i);
      await claudeSession(home, '-work-repo', 'human-1', 2);
      await claudeSession(home, '-work-repo', 'human-2', 3);

      const sessions = await listRuntimeSessionTranscripts({
        runtimeId: 'claude', homeDir: home, limit: 100, maxSessionsPerProject: 2,
      });
      const ids = sessions.map((session) => session.id).sort();

      expect(ids).toEqual(['batch-0', 'batch-1', 'human-1', 'human-2']);
    });

    it('treats zero or a negative cap as no cap', async () => {
      const home = await makeHome();
      for (let i = 0; i < 3; i += 1) await claudeSession(home, '-work-repo', `s-${i}`, i);

      for (const cap of [0, -1]) {
        const sessions = await listRuntimeSessionTranscripts({
          runtimeId: 'claude', homeDir: home, limit: 100, maxSessionsPerProject: cap,
        });
        expect(sessions).toHaveLength(3);
      }
    });

    it('combines with updatedSince: the cap applies to sessions inside the window', async () => {
      const home = await makeHome();
      await claudeSession(home, '-work-repo', 'old', 50);
      await claudeSession(home, '-work-repo', 'new-1', 1);
      await claudeSession(home, '-work-repo', 'new-2', 2);

      const sessions = await listRuntimeSessionTranscripts({
        runtimeId: 'claude', homeDir: home, limit: 100, updatedSince: now - 30 * DAY, maxSessionsPerProject: 1,
      });

      expect(sessions.map((session) => session.id)).toEqual(['new-1']);
    });
  });
});
