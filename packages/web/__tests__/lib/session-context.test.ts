import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, afterEach } from 'vitest';
import {
  MAX_CONTEXT_ASSISTANTS,
  MAX_CONTEXT_SPACES,
  normalizeSessionContextSelectionForClient,
} from '@/lib/session-context';
import {
  resolveSessionContext,
  SessionContextResolutionError,
} from '@/lib/session-context-server';

/**
 * The Web binding of the core resolver. The full rule set is tested in core
 * (packages/mindos/src/server/session-context.test.ts); these cases pin the
 * Web wrapper's home handling (env HOME / USERPROFILE, then the OS home).
 */
const tempRoots: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('session context normalization', () => {
  it('dedupes and truncates dynamic context selection', () => {
    const selection = normalizeSessionContextSelectionForClient({
      spaces: Array.from({ length: MAX_CONTEXT_SPACES + 3 }, (_, index) => ({
        path: index === 1 ? 'Space-0' : `Space-${index}`,
      })),
      assistants: Array.from({ length: MAX_CONTEXT_ASSISTANTS + 3 }, (_, index) => ({
        id: index === 1 ? 'assistant-0' : `assistant-${index}`,
      })),
    });

    expect(selection.version).toBe(1);
    expect(selection.spaces).toHaveLength(MAX_CONTEXT_SPACES);
    expect(selection.assistants).toHaveLength(MAX_CONTEXT_ASSISTANTS);
    expect(selection.spaces.map((space) => space.path)).not.toContain('Space-1');
    expect(selection.assistants.map((assistant) => assistant.id)).not.toContain('assistant-1');
  });
});

describe('session context server resolver', () => {
  it('defaults omitted WorkDir to the server mindRoot', () => {
    const mindRoot = tempDir('mindos-mind-');
    const projectRoot = tempDir('mindos-project-');

    const result = resolveSessionContext({
      requestedWorkDir: undefined,
      requestedSelection: undefined,
      mindRoot,
      projectRoot,
    });

    expect(result.resolvedWorkDir.path).toBe(realpathSync(mindRoot));
    expect(result.resolvedWorkDir.source).toBe('mind-root');
    expect(result.resolvedSelection.spaces).toEqual([]);
    expect(result.resolvedSelection.assistants).toEqual([]);
  });

  it('allows a WorkDir outside mindRoot when it is under projectRoot', () => {
    const mindRoot = tempDir('mindos-mind-');
    const projectRoot = tempDir('mindos-project-');
    const workDir = path.join(projectRoot, 'app');
    mkdirSync(workDir);

    const result = resolveSessionContext({
      requestedWorkDir: { source: 'manual', path: workDir },
      requestedSelection: undefined,
      mindRoot,
      projectRoot,
    });

    expect(result.resolvedWorkDir.path).toBe(realpathSync(workDir));
    expect(result.resolvedWorkDir.source).toBe('manual');
  });

  it('expands home-prefixed manual WorkDir paths before allowed-root checks', () => {
    const mindRoot = tempDir('mindos-mind-');
    const projectRoot = tempDir('mindos-project-');
    const homeRoot = tempDir('mindos-home-');
    const workDir = path.join(homeRoot, 'workspace');
    mkdirSync(workDir);

    const result = resolveSessionContext({
      requestedWorkDir: { source: 'manual', path: '~/workspace' },
      requestedSelection: undefined,
      mindRoot,
      projectRoot,
      allowedWorkDirRoots: ['~'],
      env: { HOME: homeRoot },
    });

    expect(result.resolvedWorkDir.path).toBe(realpathSync(workDir));
  });

  it('allows manual WorkDir paths under the user home by default', () => {
    const mindRoot = tempDir('mindos-mind-');
    const projectRoot = tempDir('mindos-project-');
    const homeRoot = tempDir('mindos-home-');
    const workDir = path.join(homeRoot, 'Projects', 'launch');
    mkdirSync(workDir, { recursive: true });

    const result = resolveSessionContext({
      requestedWorkDir: { source: 'manual', path: workDir },
      requestedSelection: undefined,
      mindRoot,
      projectRoot,
      env: { HOME: homeRoot },
    });

    expect(result.resolvedWorkDir.path).toBe(realpathSync(workDir));
  });

  it('rejects home-contained WorkDir symlinks that resolve outside allowed roots', () => {
    const mindRoot = tempDir('mindos-mind-');
    const projectRoot = tempDir('mindos-project-');
    const homeRoot = tempDir('mindos-home-');
    const outsideRoot = tempDir('mindos-outside-');
    const symlinkPath = path.join(homeRoot, 'linked-outside');
    symlinkSync(outsideRoot, symlinkPath, 'dir');

    expect(() => resolveSessionContext({
      requestedWorkDir: { source: 'manual', path: symlinkPath },
      requestedSelection: undefined,
      mindRoot,
      projectRoot,
      env: { HOME: homeRoot },
    })).toThrow(SessionContextResolutionError);
  });

  it('does not treat a filesystem-root HOME as a default allowed WorkDir root', () => {
    const mindRoot = tempDir('mindos-mind-');
    const projectRoot = tempDir('mindos-project-');
    const outsideRoot = tempDir('mindos-outside-');
    const filesystemRoot = path.parse(outsideRoot).root;

    expect(() => resolveSessionContext({
      requestedWorkDir: { source: 'manual', path: outsideRoot },
      requestedSelection: undefined,
      mindRoot,
      projectRoot,
      env: { HOME: filesystemRoot },
    })).toThrow(SessionContextResolutionError);
  });

  it('falls back to the OS home when the env carries no HOME', () => {
    const mindRoot = tempDir('mindos-mind-');
    const projectRoot = tempDir('mindos-project-');
    const osHome = os.homedir();

    const result = resolveSessionContext({
      requestedWorkDir: { source: 'manual', path: '~' },
      requestedSelection: undefined,
      mindRoot,
      projectRoot,
      env: {},
    });

    expect(result.resolvedWorkDir.path).toBe(realpathSync(osHome));
  });
});
