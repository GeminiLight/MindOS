import { createHash } from 'node:crypto';
import type { AcpRegistryEntry } from './types.js';
import { resolveAgentCommand, findUserOverride } from './agent-descriptors.js';
import type { AcpSessionOptions } from './session-rpc.js';

/**
 * What an agent process was started with and cannot change afterwards: the
 * resolved command and args, the environment MindOS adds (entry, user
 * override, per-turn env), the MCP servers handed to the session, and the
 * permission policy the client enforces. A pooled session is reused only when
 * the next turn would launch it the same way; otherwise a changed API key,
 * proxy, command or MCP server would keep using the old process.
 *
 * process.env is left out: it is the same for every process this server
 * starts. Per-turn details that never reach the process (cwd, signal,
 * timeouts) are left out too. Only a hash is kept, never the values.
 */
export function acpLaunchFingerprint(entry: AcpRegistryEntry, options: AcpSessionOptions | undefined): string {
  const override = findUserOverride(entry.id, options?.overrides);
  const resolved = resolveAgentCommand(entry.id, entry, override);
  const mcp = options?.mcpServers
    ? { servers: options.mcpServers }
    : options?.inheritMcpServers === false || !options?.mcpConfig
      ? null
      : { config: options.mcpConfig };
  const launch = {
    agent: entry.id,
    command: resolved.cmd,
    args: resolved.args,
    env: { ...(entry.env ?? {}), ...(resolved.env ?? {}), ...(options?.env ?? {}) },
    mcp,
    permissionMode: options?.permissionMode ?? 'auto',
  };
  return createHash('sha256').update(stableJson(launch)).digest('hex').slice(0, 32);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}
