export {
  getActiveProcesses,
  getProcess,
  killAgent,
  killAllAgents,
} from '@geminilight/mindos/protocols/acp';
export type {
  AcpClientCallbacks,
  AcpConnection,
  AcpLaunchOptions,
  AcpProcess,
} from '@geminilight/mindos/protocols/acp';

import {
  spawnAcpAgent as spawnAcpAgentCore,
  spawnAndConnect as spawnAndConnectCore,
  type AcpLaunchOptions,
  type AcpRegistryEntry,
} from '@geminilight/mindos/protocols/acp';
import { withAcpHostSettings } from '@geminilight/mindos/server';
import { readSettings } from '@/lib/settings';

// Bare process launches: overrides and env only; MCP attaches at session open.
function withAcpOverrides(agentId: string, options?: AcpLaunchOptions): AcpLaunchOptions {
  return withAcpHostSettings(agentId, options, { settings: readSettings() });
}

export function spawnAndConnect(entry: AcpRegistryEntry, options?: AcpLaunchOptions) {
  return spawnAndConnectCore(entry, withAcpOverrides(entry.id, options));
}

export function spawnAcpAgent(entry: AcpRegistryEntry, options?: AcpLaunchOptions) {
  return spawnAcpAgentCore(entry, withAcpOverrides(entry.id, options));
}
