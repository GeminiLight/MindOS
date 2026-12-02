import type { AcpRuntimeLaneDeps } from '../agent/runtime/lane-adapters.js';
import * as acp from '../protocols/acp/index.js';

/**
 * ACP session services for the server-side hosts (standalone Product Server
 * turns, automations). The Web host builds its own over `@/lib/acp/session`,
 * which layers user overrides and MCP inheritance on top.
 */
export function createServerAcpLaneDeps(): AcpRuntimeLaneDeps {
  return {
    createSession: acp.createSession,
    loadSession: acp.loadSession,
    promptStream: async (...args) => { await acp.promptStream(...args); },
    cancelPrompt: acp.cancelPrompt,
    closeSession: acp.closeSession,
    setMode: acp.setMode,
    setConfigOption: async (...args) => { await acp.setConfigOption(...args); },
    takePooledSession: acp.takePooledAcpSession,
    parkPooledSession: acp.parkAcpSession,
    setPermissionResolver: (sessionId, resolver) => acp.setSessionPermissionResolver(sessionId, resolver),
    launchFingerprint: (agentId, options) => acp.launchFingerprintForAgent(agentId, options),
  };
}
