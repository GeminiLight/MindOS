import type { MindosAgentMode } from '../mode.js';
import type { MindosPermissionMode } from './types.js';

/**
 * How MindOS's four permission levels translate into each runtime's own
 * vocabulary. This is the only place they are translated; the agent policy,
 * the Claude Code CLI lane and the ACP adapters all read from it.
 *
 * - `acp`: the policy MindOS's ACP client enforces on any agent's permission
 *   requests (readonly declines writes, ask asks, auto/full approve).
 * - `codex-acp`: codex-acp session modes. Its `read-only` asks before every
 *   edit, so it backs both Read (where the `acp` policy then declines) and Ask.
 * - `claude-acp`: claude-agent-acp session modes. Read runs as `plan`, which
 *   makes no edits at all.
 * - `claude-cli`: `claude --permission-mode`. Read is `dontAsk`: anything not
 *   pre-approved is refused instead of prompted.
 *
 * Invariant (tested): Read and Ask never map to a mode that writes without
 * asking.
 */
export const RUNTIME_PERMISSION_MODES = {
  acp: { read: 'readonly', ask: 'ask', auto: 'auto', full: 'full' },
  'codex-acp': { read: 'read-only', ask: 'read-only', auto: 'workspace-write', full: 'agent-full-access' },
  'claude-acp': { read: 'plan', ask: 'default', auto: 'auto', full: 'bypassPermissions' },
  'claude-cli': { read: 'dontAsk', ask: 'default', auto: 'auto', full: 'bypassPermissions' },
} as const satisfies Record<string, Record<MindosPermissionMode, string>>;

export type PermissionRuntime = keyof typeof RUNTIME_PERMISSION_MODES;
export type RuntimePermissionModeOf<R extends PermissionRuntime> = (typeof RUNTIME_PERMISSION_MODES)[R][MindosPermissionMode];

/** Runtimes with a native plan mode run the Plan agent mode as it, whatever the level. */
const PLAN_MODES: Partial<Record<PermissionRuntime, string>> = {
  'claude-acp': 'plan',
  'claude-cli': 'plan',
};

export function runtimePermissionMode<R extends PermissionRuntime>(
  runtime: R,
  mode: MindosPermissionMode | undefined,
  agentMode?: MindosAgentMode,
): RuntimePermissionModeOf<R> {
  const plan = agentMode === 'plan' ? PLAN_MODES[runtime] : undefined;
  return (plan ?? RUNTIME_PERMISSION_MODES[runtime][mode ?? 'ask']) as RuntimePermissionModeOf<R>;
}
