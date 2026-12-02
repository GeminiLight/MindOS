import { describe, expect, it } from 'vitest';
import { createMindosAgentPermissionPolicy } from '../mindos-pi/permission/policy.js';
import { claudeCliPermissionModeForMindosMode } from '../runtime/run.js';
import { nativeAcpModeForMindosMode } from '../runtime/acp-lane-adapter.js';
import { MINDOS_PERMISSION_MODES } from './types.js';
import {
  RUNTIME_PERMISSION_MODES,
  runtimePermissionMode,
  type PermissionRuntime,
} from './runtime-modes.js';

/**
 * One table maps MindOS's Read / Ask / Auto / Full to each runtime's own
 * vocabulary. Every translation in the codebase reads from it, so adding a
 * runtime or changing what a level means is a one-row change.
 */

const RUNTIMES = Object.keys(RUNTIME_PERMISSION_MODES) as PermissionRuntime[];

describe('the runtime permission table', () => {
  it('maps every MindOS level for every runtime', () => {
    for (const runtime of RUNTIMES) {
      for (const mode of MINDOS_PERMISSION_MODES) {
        expect(runtimePermissionMode(runtime, mode), `${runtime}/${mode}`).toEqual(expect.any(String));
      }
    }
  });

  it.each([
    ['acp', { read: 'readonly', ask: 'ask', auto: 'auto', full: 'full' }],
    ['codex-acp', { read: 'read-only', ask: 'read-only', auto: 'workspace-write', full: 'agent-full-access' }],
    ['claude-acp', { read: 'plan', ask: 'default', auto: 'auto', full: 'bypassPermissions' }],
    ['claude-cli', { read: 'dontAsk', ask: 'default', auto: 'auto', full: 'bypassPermissions' }],
  ] as const)('maps %s as documented', (runtime, expected) => {
    for (const mode of MINDOS_PERMISSION_MODES) expect(runtimePermissionMode(runtime, mode)).toBe(expected[mode]);
  });

  it('never lets Read or Ask map to a mode that writes without asking', () => {
    const unattended = new Set(['full', 'auto', 'workspace-write', 'agent-full-access', 'bypassPermissions', 'acceptEdits']);
    for (const runtime of RUNTIMES) {
      for (const mode of ['read', 'ask'] as const) {
        expect(unattended.has(runtimePermissionMode(runtime, mode)), `${runtime}/${mode}`).toBe(false);
      }
    }
  });

  it('runs the Plan agent mode as the runtime\'s plan mode where it has one, regardless of level', () => {
    for (const mode of MINDOS_PERMISSION_MODES) {
      expect(runtimePermissionMode('claude-cli', mode, 'plan')).toBe('plan');
      expect(runtimePermissionMode('claude-acp', mode, 'plan')).toBe('plan');
    }
    // Codex has no plan permission mode; Plan stays at the level's own mapping.
    expect(runtimePermissionMode('codex-acp', 'auto', 'plan')).toBe('workspace-write');
  });

  it('treats a missing level as Ask, the default', () => {
    for (const runtime of RUNTIMES) expect(runtimePermissionMode(runtime, undefined)).toBe(runtimePermissionMode(runtime, 'ask'));
  });
});

describe('every translation reads from the table', () => {
  it('the MindOS agent policy', () => {
    for (const mode of MINDOS_PERMISSION_MODES) {
      expect(createMindosAgentPermissionPolicy(mode).acpPermissionMode).toBe(runtimePermissionMode('acp', mode));
    }
  });

  it('the Claude Code CLI lane', () => {
    for (const mode of MINDOS_PERMISSION_MODES) {
      expect(claudeCliPermissionModeForMindosMode(mode)).toBe(runtimePermissionMode('claude-cli', mode));
      expect(claudeCliPermissionModeForMindosMode(mode, 'plan')).toBe('plan');
    }
  });

  it('native runtimes run through their ACP adapters', () => {
    for (const mode of MINDOS_PERMISSION_MODES) {
      expect(nativeAcpModeForMindosMode('codex', mode)).toBe(runtimePermissionMode('codex-acp', mode));
      expect(nativeAcpModeForMindosMode('claude', mode)).toBe(runtimePermissionMode('claude-acp', mode));
    }
  });
});
