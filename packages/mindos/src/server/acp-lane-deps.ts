import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AcpRuntimeLaneDeps } from '../agent/runtime/lane-adapters.js';
import {
  resolveAgentRuntimeEnvOverlay,
  type AgentRuntimeEnvironmentSettings,
} from '../agent/runtime/runtime-env.js';
import * as acp from '../protocols/acp/index.js';
import type { AcpAgentOverride, AcpSessionMcpConfigLike, AcpSessionOptions } from '../protocols/acp/index.js';
import { readRuntimeSettings } from './runtime.js';

export type AcpHostSettings = {
  acpAgents?: Record<string, AcpAgentOverride>;
  agentRuntimeEnv?: AgentRuntimeEnvironmentSettings;
};

type AcpHostOptions = Pick<AcpSessionOptions, 'env' | 'overrides' | 'mcpConfig' | 'inheritMcpServers'>;

/**
 * Layer the user's settings onto ACP session or launch options, the same way
 * for every host (Web, Product Server, automations):
 * - their per-agent overrides (command, args, env),
 * - the runtime env keys they chose to pass through to agents, except keys an
 *   override already sets, so the override wins,
 * - their MCP servers, when the host hands over a config (session opens; bare
 *   process launches have no session to attach them to).
 * Options the caller set explicitly win over settings.
 */
export function withAcpHostSettings<O extends AcpHostOptions>(
  agentId: string,
  options: O | undefined,
  host: {
    settings: AcpHostSettings;
    mcpConfig?: AcpSessionMcpConfigLike | null;
    baseEnv?: NodeJS.ProcessEnv;
    readShellEnvValue?: (key: string) => string | undefined;
  },
): O {
  const overrides = options?.overrides ?? host.settings.acpAgents;
  const overrideEnv = acp.findUserOverride(agentId, overrides)?.env ?? {};
  const { overlay } = resolveAgentRuntimeEnvOverlay({
    settings: host.settings.agentRuntimeEnv,
    ...(host.baseEnv ? { baseEnv: host.baseEnv } : {}),
    ...(host.readShellEnvValue ? { readShellEnvValue: host.readShellEnvValue } : {}),
  });
  const runtimeEnv = Object.fromEntries(Object.entries(overlay).filter(([key]) => !(key in overrideEnv)));
  return {
    ...(options ?? {}),
    env: { ...runtimeEnv, ...(options?.env ?? {}) },
    ...(overrides ? { overrides } : {}),
    ...('mcpConfig' in host ? {
      mcpConfig: options && 'mcpConfig' in options ? options.mcpConfig : host.mcpConfig,
      inheritMcpServers: options?.inheritMcpServers ?? true,
    } : {}),
  } as O;
}

/** `~/.mindos/mcp.json`, the user's MCP servers; empty when missing or unreadable, never a turn failure. */
export function readMindosMcpConfig(homeDir: string = homedir()): AcpSessionMcpConfigLike {
  try {
    const file = join(homeDir, '.mindos', 'mcp.json');
    if (!existsSync(file)) return { mcpServers: {} };
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return { mcpServers: {} };
    return {
      mcpServers: (raw.mcpServers ?? raw['mcp-servers'] ?? {}) as AcpSessionMcpConfigLike['mcpServers'],
      ...(raw.settings && typeof raw.settings === 'object' ? { settings: raw.settings as Record<string, unknown> } : {}),
    };
  } catch {
    return { mcpServers: {} };
  }
}

/**
 * ACP session services for the server-side hosts (standalone Product Server
 * turns, automations), with the user's settings layered on every open.
 */
export function createServerAcpLaneDeps(input: {
  readSettings?: () => AcpHostSettings;
  readMcpConfig?: () => AcpSessionMcpConfigLike | null;
} = {}): AcpRuntimeLaneDeps {
  const host = () => ({
    settings: (input.readSettings ?? (() => readRuntimeSettings({})))(),
    mcpConfig: (input.readMcpConfig ?? (() => readMindosMcpConfig()))(),
  });
  const withSettings = (agentId: string, options?: AcpSessionOptions) => withAcpHostSettings(agentId, options, host());
  return {
    createSession: (agentId, options) => acp.createSession(agentId, withSettings(agentId, options)),
    loadSession: (agentId, id, options) => acp.loadSession(agentId, id, withSettings(agentId, options)),
    promptStream: async (...args) => { await acp.promptStream(...args); },
    cancelPrompt: acp.cancelPrompt,
    closeSession: acp.closeSession,
    setMode: acp.setMode,
    setConfigOption: async (...args) => { await acp.setConfigOption(...args); },
    takePooledSession: acp.takePooledAcpSession,
    parkPooledSession: acp.parkAcpSession,
    setPermissionResolver: (sessionId, resolver) => acp.setSessionPermissionResolver(sessionId, resolver),
    // Same resolution as an open, so the fingerprint matches what a new session would record.
    launchFingerprint: (agentId, options) => acp.launchFingerprintForAgent(agentId, withSettings(agentId, options)),
  };
}
