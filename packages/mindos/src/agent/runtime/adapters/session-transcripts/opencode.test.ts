import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listRuntimeSessionTranscripts } from './index.js';

/**
 * OpenCode keeps every session in one SQLite file, read through the `sqlite3`
 * CLI. Measured on a real store (251MB, 16 sessions) the adapter took 42s:
 * one CLI process per session, each returning every part — tool output and
 * attached files included (31MB) — only for the parser to keep `text` parts.
 *
 * Worse, `execFile` caps output at 10MB and the error was swallowed, so a
 * session with enough tool output silently vanished from the list.
 */

function hasSqlite(): boolean {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const SQLITE = hasSqlite();
const homes: string[] = [];
const DAY = 86_400_000;
const now = Date.now();

type Seed = { id: string; directory: string; ageDays: number; user: string; toolOutputBytes?: number };

const esc = (value: string) => value.replace(/'/g, "''");

async function makeStore(seeds: Seed[]): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'mindos-opencode-'));
  homes.push(home);
  const dir = join(home, '.local', 'share', 'opencode');
  await mkdir(dir, { recursive: true });

  const sql: string[] = [
    'create table session (id text primary key, directory text not null, title text not null, time_created integer not null, time_updated integer not null);',
    'create table message (id text primary key, session_id text not null, time_created integer not null, time_updated integer not null, data text not null);',
    'create table part (id text primary key, message_id text not null, session_id text not null, time_created integer not null, time_updated integer not null, data text not null);',
    'create index part_session_idx on part (session_id);',
  ];
  for (const seed of seeds) {
    const at = now - seed.ageDays * DAY;
    sql.push(`insert into session values ('${seed.id}', '${esc(seed.directory)}', '${seed.id} title', ${at - 1000}, ${at});`);
    sql.push(`insert into message values ('${seed.id}-m1', '${seed.id}', ${at - 900}, ${at - 900}, '{"role":"user"}');`);
    sql.push(`insert into part values ('${seed.id}-p1', '${seed.id}-m1', '${seed.id}', ${at - 900}, ${at - 900}, '${esc(JSON.stringify({ type: 'text', text: seed.user }))}');`);
    sql.push(`insert into message values ('${seed.id}-m2', '${seed.id}', ${at - 800}, ${at - 800}, '{"role":"assistant"}');`);
    sql.push(`insert into part values ('${seed.id}-p2', '${seed.id}-m2', '${seed.id}', ${at - 800}, ${at - 800}, '${esc(JSON.stringify({ type: 'text', text: `reply to ${seed.id}` }))}');`);
    if (seed.toolOutputBytes) {
      // Built inside SQLite so the test does not have to pass megabytes on argv.
      sql.push(`insert into part values ('${seed.id}-p3', '${seed.id}-m2', '${seed.id}', ${at - 700}, ${at - 700}, json_object('type','tool','output', hex(randomblob(${Math.ceil(seed.toolOutputBytes / 2)}))));`);
    }
  }
  const script = join(home, 'seed.sql');
  await writeFile(script, sql.join('\n'));
  execFileSync('sqlite3', [join(dir, 'opencode.db'), `.read ${script}`]);
  return home;
}

describe.skipIf(!SQLITE)('OpenCode transcript reader', () => {
  afterEach(async () => {
    await Promise.all(homes.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('reads user and assistant text in order', async () => {
    const home = await makeStore([{ id: 'ses_a', directory: '/work/repo', ageDays: 1, user: '以后都用 pnpm' }]);

    const [session] = await listRuntimeSessionTranscripts({ runtimeId: 'opencode', homeDir: home, limit: 10 });

    expect(session?.turns?.map((turn) => [turn.role, turn.content])).toEqual([
      ['user', '以后都用 pnpm'],
      ['assistant', 'reply to ses_a'],
    ]);
  });

  it('keeps the conversation of a session whose tool output exceeds the CLI output cap', async () => {
    const home = await makeStore([
      { id: 'ses_big', directory: '/work/repo', ageDays: 1, user: '默认就跑一次吧', toolOutputBytes: 12 * 1024 * 1024 },
      { id: 'ses_small', directory: '/work/repo', ageDays: 2, user: 'hi' },
    ]);

    const sessions = await listRuntimeSessionTranscripts({ runtimeId: 'opencode', homeDir: home, limit: 10 });
    const big = sessions.find((session) => session.id === 'ses_big');

    // The session row survived before too; what was lost was its conversation.
    expect(big?.turns?.map((turn) => turn.content)).toEqual(['默认就跑一次吧', 'reply to ses_big']);
  });

  it('applies updatedSince in the query', async () => {
    const home = await makeStore([
      { id: 'ses_new', directory: '/work/repo', ageDays: 1, user: 'new' },
      { id: 'ses_old', directory: '/work/repo', ageDays: 60, user: 'old' },
    ]);

    const ids = (await listRuntimeSessionTranscripts({
      runtimeId: 'opencode', homeDir: home, limit: 10, updatedSince: now - 30 * DAY,
    })).map((session) => session.id);

    expect(ids).toEqual(['ses_new']);
  });

  it('caps sessions per project directory', async () => {
    const home = await makeStore([
      ...Array.from({ length: 5 }, (_, i) => ({ id: `ses_batch${i}`, directory: '/tmp/batch', ageDays: 1 + i / 10, user: 'x' })),
      { id: 'ses_human', directory: '/work/repo', ageDays: 3, user: '以后都用 pnpm' },
    ]);

    const ids = (await listRuntimeSessionTranscripts({
      runtimeId: 'opencode', homeDir: home, limit: 50, maxSessionsPerProject: 2,
    })).map((session) => session.id).sort();

    expect(ids).toEqual(['ses_batch0', 'ses_batch1', 'ses_human']);
  });

  it('returns nothing when the store does not exist', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mindos-opencode-empty-'));
    homes.push(home);

    await expect(listRuntimeSessionTranscripts({ runtimeId: 'opencode', homeDir: home })).resolves.toEqual([]);
  });

  it('treats an id containing a quote as data, not SQL', async () => {
    const home = await makeStore([{ id: 'ses_a', directory: '/work/repo', ageDays: 1, user: 'hi' }]);

    await expect(listRuntimeSessionTranscripts({
      runtimeId: 'opencode', homeDir: home, sessionId: "x' or '1'='1",
    })).resolves.toEqual([]);
  });
});
