export {
  cancelPrompt,
  closeAllSessions,
  closeSession,
  getActiveSessions,
  getActiveSessionSnapshots,
  getSession,
  getSessionSnapshot,
  listSessions,
  prompt,
  promptStream,
  setConfigOption,
  setMode,
} from '@geminilight/mindos/protocols/acp';
export type {
  AcpRegistryEntry,
  AcpSession,
  AcpSessionOptions,
} from '@geminilight/mindos/protocols/acp';

import {
  createSession as createSessionCore,
  createSessionFromEntry as createSessionFromEntryCore,
  listSessionsForAgent as listSessionsForAgentCore,
  loadSession as loadSessionCore,
  launchFingerprintForAgent as launchFingerprintCore,
  type AcpRegistryEntry,
  type AcpSessionOptions,
} from '@geminilight/mindos/protocols/acp';
import { withAcpHostSettings } from '@geminilight/mindos/server';
import { readSettings } from '@/lib/settings';
import { readMcpConfig } from '@/lib/pi-integration/mcp-config';

function withAcpOverrides(agentId: string, options?: AcpSessionOptions): AcpSessionOptions {
  return withAcpHostSettings(agentId, options, { settings: readSettings(), mcpConfig: readMcpConfig() });
}

export function createSession(agentId: string, options?: AcpSessionOptions) {
  return createSessionCore(agentId, withAcpOverrides(agentId, options));
}

export function createSessionFromEntry(entry: AcpRegistryEntry, options?: AcpSessionOptions) {
  return createSessionFromEntryCore(entry, withAcpOverrides(entry.id, options));
}

export function loadSession(agentId: string, existingSessionId: string, options?: AcpSessionOptions) {
  return loadSessionCore(agentId, existingSessionId, withAcpOverrides(agentId, options));
}

/** Same option resolution as createSession, so the fingerprint matches what a new session would record. */
export function launchFingerprintForAgent(agentId: string, options?: AcpSessionOptions) {
  return launchFingerprintCore(agentId, withAcpOverrides(agentId, options));
}

export function listSessionsForAgent(
  agentId: string,
  options?: AcpSessionOptions & { cursor?: string; cwd?: string },
) {
  return listSessionsForAgentCore(agentId, withAcpOverrides(agentId, options));
}
