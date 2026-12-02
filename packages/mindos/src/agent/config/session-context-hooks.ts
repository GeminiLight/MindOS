/**
 * Session-start hooks that give Claude Code and Codex the rules this user
 * approved in MindOS.
 *
 * Both agents run a `SessionStart` command when a session starts, resumes or is
 * cleared/compacted, and add whatever it prints to the model's context. MindOS
 * installs one such command, `mindos echo --context`, which prints
 * `.mindos/user-preferences.md` fresh every time. There is still exactly one
 * copy of each rule: nothing is pasted into CLAUDE.md or AGENTS.md, so a rule
 * the user edits or removes in MindOS is gone from the next session too.
 *
 * Writing to a user's agent settings is invasive, so the rules here are strict:
 * edit the JSON in place (other settings, other hooks and comments survive),
 * refuse a file that does not parse or has an unexpected shape, never create an
 * agent's config directory for an agent that is not installed, and recognise
 * our own entry so install is idempotent and uninstall removes nothing else.
 *
 * Codex asks the user to trust a hook the first time it sees its command, and
 * again whenever the command changes. The command is therefore built from
 * stable absolute paths and is only rewritten when it actually differs.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { parseJsonc, removeJsoncValue, setJsoncValue } from '../../foundation/shared/utils/jsonc.js';
import { writeFileAtomically } from './formats.js';

export const SESSION_CONTEXT_AGENTS = ['claude', 'codex'] as const;
export type SessionContextAgent = (typeof SESSION_CONTEXT_AGENTS)[number];

/** Every way a session begins with an empty context, so rules are never missing. */
export const SESSION_CONTEXT_MATCHER = 'startup|resume|clear|compact';
const SESSION_CONTEXT_ARGS = ['echo', '--context'];
const HOOK_TIMEOUT_SECONDS = 10;
const CODEX_STATUS_MESSAGE = 'Loading your MindOS rules';
/** Ours, however it was written: `mindos echo --context` or the absolute form. */
const OWN_COMMAND = /(^|\s|")echo\s+--context\s*$/;

export type SessionContextHookOptions = {
  /** `[node, cli.js]`, or `[binary]` for a single-binary build. Absolute paths. */
  invocation: string[];
  homeDir?: string;
  env?: Record<string, string | undefined>;
};

export type SessionContextHookState =
  /** Our hook is present with exactly the expected command. */
  | 'installed'
  /** Our hook is present but points somewhere else (Node upgraded, MindOS moved). */
  | 'stale'
  | 'absent'
  /** The settings file exists but MindOS will not edit it. */
  | 'unreadable'
  /** The agent's config directory does not exist. */
  | 'agent-missing';

export type SessionContextHookStatus = {
  agent: SessionContextAgent;
  state: SessionContextHookState;
  path: string;
  command: string;
  /** Why the file is unreadable, for the UI to show. */
  error?: string;
};

export type SessionContextHookChange = { agent: SessionContextAgent; path: string; changed: boolean };

type HookEntry = Record<string, unknown> & { type?: unknown; command?: unknown };
type HookGroup = Record<string, unknown> & { hooks?: unknown };

/**
 * How a hook should start MindOS. A single-binary build (Bun) runs itself; a
 * Node install runs `node cli.js`. `MINDOS_NODE_BIN` is what `mindos start`
 * hands the Web server, so the hook uses the same Node the user's MindOS does.
 */
export function resolveSessionContextInvocation(input: {
  env: Record<string, string | undefined>;
  execPath: string;
  cliPath: string;
}): string[] {
  const binary = input.env.MINDOS_BINARY_EXECUTOR?.trim();
  if (binary) return [binary];
  return [input.env.MINDOS_NODE_BIN?.trim() || input.execPath, input.cliPath];
}

export function buildSessionContextCommand(invocation: string[]): string {
  if (invocation.length === 0) throw new Error('MindOS hook invocation is empty.');
  for (const part of invocation) {
    if (!part || !isAbsolute(part)) throw new Error(`MindOS hook needs absolute paths, got "${part}".`);
    // The agents run the command through a shell; a quote or newline in a path
    // would escape the quoting below.
    if (/["\r\n]/.test(part)) throw new Error(`MindOS hook path cannot contain quotes or newlines: ${part}`);
  }
  return [...invocation.map((part) => `"${part}"`), ...SESSION_CONTEXT_ARGS].join(' ');
}

export function sessionContextConfigDir(agent: SessionContextAgent, options: Pick<SessionContextHookOptions, 'homeDir' | 'env'>): string {
  const env = options.env ?? process.env;
  const home = options.homeDir ?? homedir();
  if (agent === 'claude') return env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude');
  return env.CODEX_HOME?.trim() || join(home, '.codex');
}

export function sessionContextHookPath(agent: SessionContextAgent, options: Pick<SessionContextHookOptions, 'homeDir' | 'env'>): string {
  return join(sessionContextConfigDir(agent, options), agent === 'claude' ? 'settings.json' : 'hooks.json');
}

export function getSessionContextHookStatus(agent: SessionContextAgent, options: SessionContextHookOptions): SessionContextHookStatus {
  const path = sessionContextHookPath(agent, options);
  const command = buildSessionContextCommand(options.invocation);
  const base = { agent, path, command };
  if (!isDirectory(dirname(path))) return { ...base, state: 'agent-missing' };
  if (!existsSync(path)) return { ...base, state: 'absent' };

  let groups: HookGroup[];
  try {
    groups = readSessionStartGroups(path, readFileSync(path, 'utf-8')).groups;
  } catch (error) {
    return { ...base, state: 'unreadable', error: error instanceof Error ? error.message : String(error) };
  }
  const ours = groups.flatMap(hookEntries).filter(isOwnEntry);
  if (ours.length === 0) return { ...base, state: 'absent' };
  const exact = ours.length === 1 && groups.some(isExactGroup(agent, command));
  return { ...base, state: exact ? 'installed' : 'stale' };
}

export function installSessionContextHook(agent: SessionContextAgent, options: SessionContextHookOptions): SessionContextHookChange {
  const path = sessionContextHookPath(agent, options);
  const command = buildSessionContextCommand(options.invocation);
  if (!isDirectory(dirname(path))) {
    throw new Error(`${agentLabel(agent)} config directory not found at ${dirname(path)}. Install or open ${agentLabel(agent)} once first.`);
  }

  const text = existsSync(path) ? readFileSync(path, 'utf-8') : '';
  const { groups } = readSessionStartGroups(path, text);
  const others = withoutOwnEntries(groups);
  const ours = groups.flatMap(hookEntries).filter(isOwnEntry);
  if (ours.length === 1 && groups.some(isExactGroup(agent, command))) return { agent, path, changed: false };

  const next = setJsoncValue(text, ['hooks', 'SessionStart'], [...others, ownGroup(agent, command)]);
  writeFileAtomically(path, next);
  return { agent, path, changed: true };
}

export function uninstallSessionContextHook(agent: SessionContextAgent, options: Pick<SessionContextHookOptions, 'homeDir' | 'env'>): SessionContextHookChange {
  const path = sessionContextHookPath(agent, options);
  if (!existsSync(path)) return { agent, path, changed: false };

  const text = readFileSync(path, 'utf-8');
  const { groups, hooks } = readSessionStartGroups(path, text);
  if (!groups.flatMap(hookEntries).some(isOwnEntry)) return { agent, path, changed: false };

  const others = withoutOwnEntries(groups);
  let next: string;
  if (others.length > 0) {
    next = setJsoncValue(text, ['hooks', 'SessionStart'], others);
  } else if (Object.keys(hooks).length > 1) {
    next = removeJsoncValue(text, ['hooks', 'SessionStart']);
  } else {
    // MindOS was the only hook; leave the file as it was before we came.
    next = removeJsoncValue(text, ['hooks']);
  }
  writeFileAtomically(path, next);
  return { agent, path, changed: true };
}

function readSessionStartGroups(path: string, text: string): { groups: HookGroup[]; hooks: Record<string, unknown> } {
  // Strict on purpose: the MCP installer tolerates a recoverable syntax slip,
  // but an edit to a half-broken settings file could change what the agent
  // reads elsewhere in it. The user fixes the file, then we edit.
  let value: Record<string, unknown>;
  try {
    value = text.trim() ? parseJsonc(text) : {};
  } catch (error) {
    throw new Error(`Failed to parse ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const hooks = value.hooks;
  if (hooks === undefined) return { groups: [], hooks: {} };
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) {
    throw new Error(`${path}: "hooks" is not an object, so MindOS will not edit it.`);
  }
  const sessionStart = (hooks as Record<string, unknown>).SessionStart;
  if (sessionStart === undefined) return { groups: [], hooks: hooks as Record<string, unknown> };
  if (!Array.isArray(sessionStart) || !sessionStart.every((group) => group && typeof group === 'object' && !Array.isArray(group))) {
    throw new Error(`${path}: "hooks.SessionStart" is not a list of hook groups, so MindOS will not edit it.`);
  }
  return { groups: sessionStart as HookGroup[], hooks: hooks as Record<string, unknown> };
}

function hookEntries(group: HookGroup): HookEntry[] {
  return Array.isArray(group.hooks) ? (group.hooks.filter((entry) => entry && typeof entry === 'object') as HookEntry[]) : [];
}

function isOwnEntry(entry: HookEntry): boolean {
  return entry.type === 'command' && typeof entry.command === 'string' && OWN_COMMAND.test(entry.command.trim());
}

/** Drop our entries; drop a group only if we emptied it, never one the user left empty. */
function withoutOwnEntries(groups: HookGroup[]): HookGroup[] {
  return groups.flatMap((group) => {
    const entries = hookEntries(group);
    if (!entries.some(isOwnEntry)) return [group];
    const kept = entries.filter((entry) => !isOwnEntry(entry));
    return kept.length > 0 ? [{ ...group, hooks: kept }] : [];
  });
}

function ownGroup(agent: SessionContextAgent, command: string): HookGroup {
  const hook: HookEntry = { type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS };
  if (agent === 'codex') hook.statusMessage = CODEX_STATUS_MESSAGE;
  return { matcher: SESSION_CONTEXT_MATCHER, hooks: [hook] };
}

function isExactGroup(agent: SessionContextAgent, command: string) {
  const expected = JSON.stringify(ownGroup(agent, command));
  return (group: HookGroup) => JSON.stringify(group) === expected;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function agentLabel(agent: SessionContextAgent): string {
  return agent === 'claude' ? 'Claude Code' : 'Codex';
}
