import type { AcpRuntimeLaneDeps } from '@geminilight/mindos/agent/runtime';
import { runMindosAcpAgentTurn } from '@geminilight/mindos/agent/turn';
import {
  parkAcpSession,
  setSessionPermissionResolver,
  takePooledAcpSession,
} from '@geminilight/mindos/protocols/acp';
import {
  createSession,
  loadSession,
  promptStream,
  cancelPrompt,
  closeSession,
  setConfigOption,
  setMode,
  launchFingerprintForAgent,
} from '@/lib/acp/session';

/**
 * The Web host's ACP session services, shared by the ACP lane and by Codex,
 * which runs through `codex-acp`. `runMindosAcpAgentTurn` comes from the
 * package BARREL so host vi.mock barrel contracts keep intercepting
 * (known-pitfalls barrel-mock rule).
 */
export function createWebAcpLaneDeps(): AcpRuntimeLaneDeps {
  return {
    runAcpTurn: runMindosAcpAgentTurn,
    createSession: (agentId, options) => createSession(agentId, options),
    loadSession: (agentId, externalSessionId, options) => loadSession(agentId, externalSessionId, options),
    promptStream: async (sessionId, prompt, onUpdate, options) => {
      await promptStream(sessionId, prompt, onUpdate, options);
    },
    cancelPrompt: (sessionId) => cancelPrompt(sessionId),
    closeSession: (sessionId, options) => closeSession(sessionId, options),
    setMode: (sessionId, modeId) => setMode(sessionId, modeId),
    setConfigOption: async (sessionId, configId, value) => {
      await setConfigOption(sessionId, configId, value);
    },
    takePooledSession: (key) => takePooledAcpSession(key),
    parkPooledSession: (sessionId, key) => parkAcpSession(sessionId, key),
    setPermissionResolver: (sessionId, resolver) => setSessionPermissionResolver(sessionId, resolver),
    launchFingerprint: (agentId, options) => launchFingerprintForAgent(agentId, options),
  };
}
