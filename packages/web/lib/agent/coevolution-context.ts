import {
  resolveCoevolutionTurnContext as resolveCoevolutionTurnContextInCore,
  type MindosCoevolutionTurnContext,
} from '@geminilight/mindos/agent/turn';

/**
 * The Web host's seam for the Echo workspace task context. The logic lives in
 * core (agent/turn/prepare.ts), shared with the standalone Product Server;
 * this wrapper keeps a host-level module that tests can stub.
 */
export function resolveCoevolutionTurnContext(input: {
  mindRoot: string;
  chatSessionId?: string;
  prompt: string;
  interactiveTools: boolean;
}): Promise<MindosCoevolutionTurnContext> {
  return resolveCoevolutionTurnContextInCore(input);
}
