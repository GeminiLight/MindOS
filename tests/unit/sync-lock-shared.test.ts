import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * `mindos sync` (CLI and its daemon) and the Product Server's sync routes run
 * git against the same mind root. They must agree on the lock, or both can
 * commit and push at once.
 */

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('the sync lock shared by the CLI and the Product Server', () => {
  it('lives at the same path for both', async () => {
    const cli = await import('../../packages/mindos/bin/lib/sync.js');
    const server = await import('../../packages/mindos/src/server/handlers/sync.ts');
    const mindRoot = mkdtempSync(join(tmpdir(), 'mindos-shared-lock-'));
    roots.push(mindRoot);
    expect(cli.getSyncLockPath(mindRoot)).toBe(server.getServerSyncLockPath(mindRoot));
  });

  it('keeps the CLI out while the server holds it, and lets it in afterwards', async () => {
    const cli = await import('../../packages/mindos/bin/lib/sync.js');
    const protocol = await import('../../packages/mindos/src/server/sync-protocol.ts');
    const mindRoot = mkdtempSync(join(tmpdir(), 'mindos-shared-lock-'));
    roots.push(mindRoot);
    const lockDir = join(cli.getSyncLockPath(mindRoot), '..');

    const serverLock = protocol.acquireSyncLock(mindRoot, 'gitignore-save', { lockDir });
    try {
      expect(() => cli.acquireSyncLock(mindRoot, 'sync-now', { waitMs: 0 })).toThrow(/SYNC_LOCKED: Sync is already running \(owner=gitignore-save/);
    } finally {
      protocol.releaseSyncLock(serverLock);
    }
    const cliLock = cli.acquireSyncLock(mindRoot, 'sync-now', { waitMs: 0 });
    cli.releaseSyncLock(cliLock);
  });
});
