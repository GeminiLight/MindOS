import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acquireSyncLock,
  ensureProtectedGitignoreEntries,
  getSyncLockPath,
  isSyncLockedError,
  normalizeConflicts,
  normalizeHttpsRemoteCredentials,
  redactGitRemote,
  releaseSyncLock,
  sanitizeGitEnv,
  SyncLockedError,
} from './sync-protocol.js';

/**
 * The CLI and the Product Server run git sync against the same mind root
 * concurrently; these are the rules both sides must agree on.
 */

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tempDir = () => { const dir = mkdtempSync(join(tmpdir(), 'mindos-sync-protocol-')); dirs.push(dir); return dir; };

describe('the sync lock', () => {
  it('keeps the on-disk path existing installs already use', () => {
    const expected = createHash('sha256').update(resolve('/tmp/mind')).digest('hex').slice(0, 16);
    expect(getSyncLockPath('/tmp/mind', '/locks')).toBe(join('/locks', `${expected}.lock`));
  });

  it('lets one holder in, refuses a second, and frees on release', () => {
    const lockDir = tempDir();
    const lock = acquireSyncLock('/tmp/mind', 'sync-now', { lockDir });
    // Same process: never waits, even with a wait budget, or it would deadlock.
    expect(() => acquireSyncLock('/tmp/mind', 'pull', { lockDir, waitMs: 1000 })).toThrow(SyncLockedError);
    releaseSyncLock(lock);
    releaseSyncLock(acquireSyncLock('/tmp/mind', 'pull', { lockDir }));
  });

  it('replaces a lock whose owner process is gone, even if owner.json has a BOM', () => {
    const lockDir = tempDir();
    const lockPath = getSyncLockPath('/tmp/mind', lockDir);
    mkdirSync(lockPath, { recursive: true });
    writeFileSync(join(lockPath, 'owner.json'), `﻿${JSON.stringify({ pid: 2 ** 30, hostname: hostname(), startedAt: new Date().toISOString() })}`);

    const lock = acquireSyncLock('/tmp/mind', 'sync-now', { lockDir });
    expect(lock.lockPath).toBe(lockPath);
    releaseSyncLock(lock);
  });

  it('waits for a live lock from another process up to the budget, then reports who holds it', () => {
    const lockDir = tempDir();
    const lockPath = getSyncLockPath('/tmp/mind', lockDir);
    mkdirSync(lockPath, { recursive: true });
    // pid 1 is always alive and is not us.
    writeFileSync(join(lockPath, 'owner.json'), JSON.stringify({ pid: 1, hostname: hostname(), operation: 'daemon-pull', startedAt: new Date().toISOString() }));

    const started = Date.now();
    let error: unknown;
    try { acquireSyncLock('/tmp/mind', 'sync-now', { lockDir, waitMs: 120, retryMs: 25 }); } catch (caught) { error = caught; }
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    expect(isSyncLockedError(error)).toBe(true);
    expect(isSyncLockedError(new Error('\x1B[31mSYNC_LOCKED: Sync is already running\x1B[39m'))).toBe(true);
    expect(isSyncLockedError(new Error('push rejected'))).toBe(false);
    expect((error as Error).message).toBe(`SYNC_LOCKED: Sync is already running (owner=daemon-pull, pid=1, startedAt=${(error as SyncLockedError).owner?.startedAt})`);
  });

  it('does not delete a lock someone else took over after ours went stale', () => {
    const lockDir = tempDir();
    const lock = acquireSyncLock('/tmp/mind', 'sync-now', { lockDir });
    writeFileSync(join(lock.lockPath, 'owner.json'), JSON.stringify({ pid: 1, token: 'someone-else' }));
    releaseSyncLock(lock);
    expect(existsSync(lock.lockPath)).toBe(true);
  });
});

describe('protected .gitignore entries', () => {
  it('appends every missing entry, the local sqlite stores included', () => {
    const next = ensureProtectedGitignoreEntries('node_modules/\n*.sync-conflict\n');
    expect(next).toContain('INSTRUCTION.md');
    expect(next).toContain('.mindos/db/');
    expect(next.match(/\*\.sync-conflict/g)).toHaveLength(1);
  });

  it('leaves a complete file untouched', () => {
    const full = '*.sync-conflict\r\nINSTRUCTION.md\r\n.mindos/db/\r\n';
    expect(ensureProtectedGitignoreEntries(full)).toBe(full);
  });
});

describe('remotes and credentials', () => {
  it('redacts embedded credentials from HTTPS remotes only', () => {
    expect(redactGitRemote('https://user:ghp_secret@github.com/a/b.git')).toBe('https://github.com/a/b.git');
    expect(redactGitRemote('git@github.com:a/b.git')).toBe('git@github.com:a/b.git');
    expect(redactGitRemote(null)).toBeNull();
  });

  it('takes the token from the argument, the password, or a token-shaped username', () => {
    expect(normalizeHttpsRemoteCredentials('https://x:pw@h/r.git', 'arg')).toEqual({ remote: 'https://h/r.git', token: 'arg' });
    expect(normalizeHttpsRemoteCredentials('https://x:pw@h/r.git')).toEqual({ remote: 'https://h/r.git', token: 'pw' });
    expect(normalizeHttpsRemoteCredentials('https://ghp_abc@h/r.git')).toEqual({ remote: 'https://h/r.git', token: 'ghp_abc' });
    expect(normalizeHttpsRemoteCredentials('https://alice@h/r.git')).toEqual({ remote: 'https://h/r.git' });
  });
});

describe('sync state and git env', () => {
  it('reads conflicts in the list, single-object and legacy string forms', () => {
    expect(normalizeConflicts(['a.md', { file: ' b.md ', noBackup: true }, { file: '' }, 3])).toEqual([{ file: 'a.md' }, { file: 'b.md', noBackup: true }]);
    expect(normalizeConflicts({ file: 'c.md', time: 't' })).toEqual([{ file: 'c.md', time: 't' }]);
    expect(normalizeConflicts(undefined)).toEqual([]);
  });

  it('strips env vars that would point git at another repository', () => {
    expect(sanitizeGitEnv({ GIT_DIR: '/x', GIT_WORK_TREE: '/y', GIT_AUTHOR_NAME: 'me', PATH: '/bin' })).toEqual({ GIT_AUTHOR_NAME: 'me', PATH: '/bin' });
  });
});
