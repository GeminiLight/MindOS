import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * The git-sync protocol shared by the `mindos sync` CLI (bin/lib/sync.js,
 * via its generated bundle) and the Product Server's sync routes
 * (handlers/sync.ts). Both run git against the same mind root at the same
 * time, so the lock, the protected .gitignore entries and the credential
 * handling must be identical; they used to be two hand-kept copies.
 */

// ── Git environment ─────────────────────────────────────────────────────────

/**
 * Env vars that make git operate on a different repository than the explicit
 * `cwd`. Inherited from a git hook (pre-push), they silently redirect
 * add/commit/push elsewhere (real incident: a test run committed onto the
 * development worktree). Never legitimate input to MindOS sync.
 */
export const GIT_REPO_TARGETING_VARS: readonly string[] = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_QUARANTINE_PATH',
];

export function sanitizeGitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const blocked = new Set(GIT_REPO_TARGETING_VARS);
  return Object.fromEntries(Object.entries(base).filter(([key]) => !blocked.has(key))) as NodeJS.ProcessEnv;
}

export function gitFailureMessage(prefix: string, error: unknown): string {
  const text = (value: unknown) => (Buffer.isBuffer(value) ? value.toString('utf-8') : String(value ?? '')).trim();
  const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {};
  const detail = text(record.stderr) || text(record.stdout) || (error instanceof Error ? error.message : String(error ?? ''));
  return `${prefix}: ${detail || 'unknown error'}`;
}

// ── .gitignore entries sync must always keep ────────────────────────────────

/**
 * Never synced: conflict backups, MindOS system files regenerated on update,
 * and the local sqlite stores under .mindos/db/ (binary, with WAL/SHM
 * sidecars a pull under an open connection would corrupt).
 */
export const PROTECTED_SYNC_IGNORES: readonly string[] = ['*.sync-conflict', 'INSTRUCTION.md', '.mindos/db/'];

/** `content` with any missing protected entry appended; unchanged when all are present. */
export function ensureProtectedGitignoreEntries(content: string): string {
  const lines = new Set(content.split(/\r?\n/).map((line) => line.trim()));
  const missing = PROTECTED_SYNC_IGNORES.filter((entry) => !lines.has(entry));
  if (missing.length === 0) return content;
  const appendix = ['# MindOS protected sync files', ...missing, ''].join('\n');
  const base = content.trimEnd();
  return base ? `${base}\n\n${appendix}` : appendix;
}

// ── Remote URLs and credentials ─────────────────────────────────────────────

/** An HTTP(S) remote with any embedded user/password removed; other remotes unchanged. */
export function redactGitRemote(remote: string | null | undefined): string | null {
  if (!remote) return null;
  if (!/^https?:\/\//i.test(remote)) return remote;
  try {
    const parsed = new URL(remote);
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    return remote.replace(/^(https?:\/\/)[^/@]+@/i, '$1');
  }
}

export function looksLikeAccessToken(value: string | null | undefined): boolean {
  return Boolean(value) && /^(gh[pousr]_|github_pat_|glpat-|pat_)/i.test(value!);
}

/**
 * Split credentials out of an HTTPS remote: the bare URL, and the token from
 * the argument, else the URL's password, else a token-shaped username.
 */
export function normalizeHttpsRemoteCredentials(remote: string, token?: string): { remote: string; token?: string } {
  if (!/^https?:\/\//i.test(remote)) return { remote, ...(token ? { token } : {}) };
  try {
    const parsed = new URL(remote);
    const password = parsed.password ? decodeURIComponent(parsed.password) : '';
    const username = parsed.username ? decodeURIComponent(parsed.username) : '';
    parsed.username = '';
    parsed.password = '';
    const resolved = token || password || (looksLikeAccessToken(username) ? username : '');
    return { remote: parsed.toString(), ...(resolved ? { token: resolved } : {}) };
  } catch {
    return { remote, ...(token ? { token } : {}) };
  }
}

// ── Conflicts recorded in sync-state.json ───────────────────────────────────

export type SyncConflict = { file: string; time?: string; noBackup?: boolean; localExists?: boolean; remoteExists?: boolean };

/** Accepts the current list form and the older single-object / string forms. */
export function normalizeConflicts(value: unknown): SyncConflict[] {
  const items = Array.isArray(value) ? value : (value && typeof value === 'object' ? [value] : []);
  const conflicts: SyncConflict[] = [];
  for (const item of items) {
    if (typeof item === 'string') {
      if (item.trim()) conflicts.push({ file: item.trim() });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const file = typeof record.file === 'string' ? record.file.trim() : '';
    if (!file) continue;
    conflicts.push({
      file,
      ...(typeof record.time === 'string' && record.time ? { time: record.time } : {}),
      ...(record.noBackup === true ? { noBackup: true } : {}),
      ...(typeof record.localExists === 'boolean' ? { localExists: record.localExists } : {}),
      ...(typeof record.remoteExists === 'boolean' ? { remoteExists: record.remoteExists } : {}),
    });
  }
  return conflicts;
}

// ── The cross-process sync lock ─────────────────────────────────────────────

/**
 * One lock per mind root: a directory `<lockDir>/<sha256(root)[0..16]>.lock`
 * (mkdir is atomic) holding `owner.json`. A lock is stale when its owner on
 * this host is dead, when an owner on another host is older than 30 minutes,
 * or when an owner without a pid is older than 5 minutes.
 */
export const SYNC_LOCK_OWNER_STALE_MS = 5 * 60 * 1000;
export const SYNC_LOCK_ALIVE_HARD_STALE_MS = 30 * 60 * 1000;

export type SyncLockOwner = { pid?: number; hostname?: string; operation?: string; mindRoot?: string; startedAt?: string; token?: string };
export type SyncLock = { lockPath: string; token: string };

export function defaultSyncLockDir(): string {
  return join(homedir(), '.mindos', 'sync-locks');
}

export function getSyncLockPath(mindRoot: string, lockDir: string = defaultSyncLockDir()): string {
  const hash = createHash('sha256').update(resolve(mindRoot || '.')).digest('hex').slice(0, 16);
  return join(lockDir, `${hash}.lock`);
}

export function formatSyncLockedMessage(owner: SyncLockOwner | null | undefined): string {
  const parts: string[] = [];
  if (owner?.operation) parts.push(`owner=${owner.operation}`);
  if (owner?.pid) parts.push(`pid=${owner.pid}`);
  if (owner?.startedAt) parts.push(`startedAt=${owner.startedAt}`);
  return `SYNC_LOCKED: Sync is already running${parts.length ? ` (${parts.join(', ')})` : ''}`;
}

export class SyncLockedError extends Error {
  readonly code = 'SYNC_LOCKED' as const;
  constructor(readonly owner: SyncLockOwner | null) {
    super(formatSyncLockedMessage(owner));
    this.name = 'SyncLockedError';
  }
}

/** A SyncLockedError, or an error carrying its message anywhere (e.g. a child CLI's colored stderr). */
export function isSyncLockedError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : '';
  const message = error instanceof Error ? error.message : String(error ?? '');
  return code === 'SYNC_LOCKED' || /SYNC_LOCKED/i.test(message);
}

export function readSyncLockOwner(lockPath: string): SyncLockOwner | null {
  try {
    return JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf-8').replace(/^﻿/, '')) as SyncLockOwner;
  } catch {
    return null;
  }
}

export function isProcessAlive(pid: number | undefined): boolean {
  if (!Number.isInteger(pid) || pid! <= 0) return false;
  try {
    process.kill(pid!, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function lockAgeMs(lockPath: string, owner: SyncLockOwner | null): number {
  const startedAt = owner?.startedAt ? new Date(owner.startedAt).getTime() : Number.NaN;
  if (Number.isFinite(startedAt)) return Math.max(0, Date.now() - startedAt);
  try {
    return Math.max(0, Date.now() - statSync(lockPath).mtimeMs);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function isSyncLockStale(lockPath: string): boolean {
  const owner = readSyncLockOwner(lockPath);
  const age = lockAgeMs(lockPath, owner);
  if (!owner || typeof owner !== 'object') return age > SYNC_LOCK_OWNER_STALE_MS;
  if (owner.hostname && owner.hostname !== hostname()) return age > SYNC_LOCK_ALIVE_HARD_STALE_MS;
  if (owner.pid) return !isProcessAlive(owner.pid);
  return age > SYNC_LOCK_OWNER_STALE_MS;
}

function sleepSync(ms: number): void {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Take the lock, replacing a stale one. With `waitMs` > 0 a live lock held by
 * another process is retried until the deadline (a blocking wait: CLI only;
 * a server must pass 0 so a request never blocks its event loop).
 * Throws SyncLockedError when the lock stays held.
 */
export function acquireSyncLock(
  mindRoot: string,
  operation: string,
  options: { lockDir?: string; waitMs?: number; retryMs?: number } = {},
): SyncLock {
  const lockPath = getSyncLockPath(mindRoot, options.lockDir);
  mkdirSync(dirname(lockPath), { recursive: true });
  const token = randomUUID();
  const deadline = Date.now() + Math.max(0, options.waitMs ?? 0);
  const retryMs = Math.max(25, options.retryMs ?? 200);

  while (true) {
    try {
      mkdirSync(lockPath);
      try {
        writeFileSync(join(lockPath, 'owner.json'), `${JSON.stringify({
          pid: process.pid,
          hostname: hostname(),
          operation,
          mindRoot: resolve(mindRoot || '.'),
          startedAt: new Date().toISOString(),
          token,
        }, null, 2)}\n`, 'utf-8');
      } catch (error) {
        rmSync(lockPath, { recursive: true, force: true });
        throw error;
      }
      return { lockPath, token };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
      if (isSyncLockStale(lockPath)) {
        rmSync(lockPath, { recursive: true, force: true });
        continue;
      }
      const owner = readSyncLockOwner(lockPath);
      // Our own process already holds it: waiting would deadlock.
      if (owner?.pid === process.pid || Date.now() >= deadline) throw new SyncLockedError(owner);
      sleepSync(Math.min(retryMs, deadline - Date.now()));
    }
  }
}

/** Release only a lock we still own (a stale-replaced lock belongs to someone else now). */
export function releaseSyncLock(lock: SyncLock): void {
  if (readSyncLockOwner(lock.lockPath)?.token === lock.token) {
    rmSync(lock.lockPath, { recursive: true, force: true });
  }
}
