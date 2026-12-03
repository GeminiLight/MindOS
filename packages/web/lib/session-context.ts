/**
 * Session WorkDir / context-selection normalization. The rules live in core
 * (`@geminilight/mindos/agent/turn/session-context`, browser-safe) so the Web
 * host and the Product Server share them; this module keeps the Web import
 * path for UI components.
 */
export {
  MAX_CONTEXT_ASSISTANTS,
  MAX_CONTEXT_SPACES,
  canEditSessionWorkDir,
  defaultSessionContextSelection,
  defaultSessionWorkDir,
  getEffectiveSessionContextSelection,
  getEffectiveSessionWorkDir,
  getRuntimeBindingCwd,
  normalizeSessionContextSelectionForClient,
  normalizeSessionWorkDirForClient,
} from '@geminilight/mindos/agent/turn/session-context';
