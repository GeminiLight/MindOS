import os from 'node:os';
import {
  fallbackSessionContextResolution,
  readPersistedAgentSession as readPersistedAgentSessionInCore,
  resolveSessionContext as resolveSessionContextInCore,
  SessionContextResolutionError,
  type ResolveSessionContextInput,
  type SessionContextResolution,
} from '@geminilight/mindos/server';

/**
 * Web binding of the core session-context resolver
 * (`packages/mindos/src/server/session-context.ts`, shared with the Product
 * Server). Web keeps its own home rule: env HOME / USERPROFILE, then the OS
 * home, and the default session store under that home.
 */
export {
  fallbackSessionContextResolution,
  SessionContextResolutionError,
};
export type {
  PriorRunSummary,
  ResolvedContextAssistant,
  ResolvedContextSpace,
  ResolvedSessionWorkDir,
  SessionContextIssue,
  SessionContextResolution,
} from '@geminilight/mindos/server';

export function resolveSessionContext(input: ResolveSessionContextInput): SessionContextResolution {
  return resolveSessionContextInCore({
    ...input,
    homeDir: input.homeDir ?? (input.env?.HOME?.trim() || input.env?.USERPROFILE?.trim() || os.homedir()),
  });
}

export function readPersistedAgentSession(sessionId: string | undefined) {
  return readPersistedAgentSessionInCore(sessionId);
}
