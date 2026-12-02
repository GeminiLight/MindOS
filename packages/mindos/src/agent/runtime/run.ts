import type { MindosNativeAgentTurnOptions, MindosNativeAgentTurnResult } from './run-lane-shared.js';
import { runNativeTurnViaAcp } from './acp-lane-adapter.js';
import { withNativeRuntimeTimeout } from './run-lane-shared.js';

export type {
  MindosAgentRuntimeSelection,
  MindosNativeAgentRuntimeKind,
  MindosNativeAgentTurnOptions,
  MindosNativeAgentTurnResult,
  MindosNativeAgentTurnServices,
  MindosRuntimePermissionOption,
  MindosRuntimePermissionRequest,
  MindosRuntimePermissionResult,
  MindosRuntimePermissionRisk,
  MindosRuntimeUserQuestion,
  MindosRuntimeUserQuestionAnswer,
  MindosRuntimeUserQuestionOption,
  MindosRuntimeUserQuestionRequest,
  MindosRuntimeUserQuestionResult,
} from './run-lane-shared.js';

const ADAPTER_NAME = { codex: 'codex-acp', claude: 'claude-agent-acp' } as const;

/**
 * Native runtime turn entrypoint. Codex and Claude Code both run through their
 * official ACP adapters (codex-acp, claude-agent-acp), which need the host's
 * ACP session services; `runNativeTurnViaAcp` keeps the native product
 * surface (events say `codex` / `claude`, the session id stays resumable).
 */
export async function runMindosNativeAgentTurn(
  options: MindosNativeAgentTurnOptions,
): Promise<MindosNativeAgentTurnResult> {
  const scoped = withNativeRuntimeTimeout(options);
  try {
    const acp = scoped.options.services?.acp;
    if (!acp) {
      const kind = scoped.options.runtime.kind;
      const adapter = ADAPTER_NAME[kind as keyof typeof ADAPTER_NAME] ?? 'its ACP adapter';
      throw new Error(`${scoped.options.runtime.name} runs through the ${adapter} adapter; this host did not provide ACP session services.`);
    }
    return await runNativeTurnViaAcp(scoped.options, acp);
  } finally {
    scoped.cleanup();
  }
}
