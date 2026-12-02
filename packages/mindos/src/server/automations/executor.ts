import {
  runMindosNativeAgentTurn,
  type MindosNativeAgentTurnOptions,
  type MindosNativeAgentTurnResult,
} from '../../agent/runtime/run.js';
import { runNativeTurnViaAcp, type AcpRuntimeLaneDeps } from '../../agent/runtime/lane-adapters.js';
import { createServerAcpLaneDeps } from '../acp-lane-deps.js';
import {
  requestStudioAutomationPermission,
  StudioAutomationApprovalRequiredError,
} from './approvals.js';
import {
  notifyStudioAutomationApprovalViaFeishu,
  type FeishuApprovalDeliveryOptions,
  type FeishuApprovalDeliveryResult,
} from './feishu-approval.js';
import type {
  StudioAutomationExecutor,
  StudioAutomationExecutorContext,
  StudioAutomationExecutorResult,
  StudioAutomationJob,
} from './types.js';
import { automationExecutionPrompt } from './event-prompt.js';

type MindosPiAutomationRunner = (
  job: StudioAutomationJob,
  context: StudioAutomationExecutorContext,
) => Promise<StudioAutomationExecutorResult>;

type NativeAutomationRunner = (
  options: MindosNativeAgentTurnOptions,
) => Promise<MindosNativeAgentTurnResult | Record<string, unknown>>;

export type CreateStudioAutomationExecutorOptions = {
  mindRoot: string;
  runMindosPi?: MindosPiAutomationRunner;
  runNative?: NativeAutomationRunner;
  /** ACP session services for Codex and approval-gated Claude jobs; defaults to the server's. */
  acpLaneDeps?: AcpRuntimeLaneDeps;
  codexCommand?: string;
  claudeCommand?: string;
  now?(): Date;
  approvalConfigPath?: string;
  notifyApproval?(options: FeishuApprovalDeliveryOptions): Promise<FeishuApprovalDeliveryResult>;
};

export function createStudioAutomationExecutor(
  options: CreateStudioAutomationExecutorOptions,
): StudioAutomationExecutor {
  const runPi = options.runMindosPi ?? (async (job, context) => {
    const { runStandaloneMindosPiAutomation } = await import('./pi-executor.js');
    return runStandaloneMindosPiAutomation({ mindRoot: options.mindRoot, job, context });
  });
  const runNative = options.runNative ?? routeNativeAutomationTurn(options.acpLaneDeps);

  return async (job, context) => {
    if (job.runtime === 'mindos-pi') return runPi(job, context);
    return executeNativeAutomation({ ...options, runNative }, job, context);
  };
}

/**
 * Codex always runs through codex-acp. Claude runs as the local CLI, except
 * when a job must be able to ask for approval: the CLI only asks through an
 * interactive prompt tool an unattended run cannot answer, while
 * claude-agent-acp asks through ACP, which reaches the automation approvals.
 */
function routeNativeAutomationTurn(acpLaneDeps: AcpRuntimeLaneDeps | undefined): NativeAutomationRunner {
  return (turn) => {
    const viaAcp = turn.runtime.kind === 'codex' || (turn.runtime.kind === 'claude' && turn.permissionMode === 'ask');
    return viaAcp
      ? runNativeTurnViaAcp(turn, acpLaneDeps ?? createServerAcpLaneDeps())
      : runMindosNativeAgentTurn(turn);
  };
}

async function executeNativeAutomation(
  options: CreateStudioAutomationExecutorOptions & { runNative: NativeAutomationRunner },
  job: StudioAutomationJob,
  context: StudioAutomationExecutorContext,
): Promise<StudioAutomationExecutorResult> {
  if (job.runtime !== 'codex' && job.runtime !== 'claude') {
    throw new Error(`Unsupported automation runtime: ${job.runtime}`);
  }
  let text = '';
  let thinking = '';
  let approvalError: StudioAutomationApprovalRequiredError | undefined;
  const toolCalls: Array<{ toolCallId: string; toolName: string; output: string; isError: boolean }> = [];
  const runtime = job.runtime;
  const prompt = automationExecutionPrompt(job, context);
  const nativeResult = await options.runNative({
    runtime: {
      id: runtime,
      name: runtime === 'codex' ? 'Codex' : 'Claude Code',
      kind: runtime,
      binaryPath: runtime === 'codex'
        ? options.codexCommand ?? process.env.MINDOS_CODEX_COMMAND ?? 'codex'
        : options.claudeCommand ?? process.env.MINDOS_CLAUDE_COMMAND ?? 'claude',
    },
    cwd: options.mindRoot,
    prompt,
    permissionMode: job.permissionMode,
    reasoningEffort: nativeEffort(job.effort),
    timeoutMs: job.timeoutMs,
    signal: context.signal,
    // Native turns stream MindOS SSE events (`text_delta`, `tool_start` …),
    // not the embedded agent's `message_update` events.
    send(event) {
      if (event.type === 'text_delta') {
        text += event.delta;
      } else if (event.type === 'thinking_delta') {
        thinking += event.delta;
      } else if (event.type === 'tool_start') {
        toolCalls.push({ toolCallId: event.toolCallId, toolName: event.toolName, output: '', isError: false });
      } else if (event.type === 'tool_end') {
        const index = toolCalls.findIndex((call) => call.toolCallId === event.toolCallId);
        if (index >= 0) toolCalls[index] = { ...toolCalls[index]!, output: event.output, isError: event.isError };
        else toolCalls.push({ toolCallId: event.toolCallId, toolName: event.toolName ?? 'unknown', output: event.output, isError: event.isError });
      }
    },
    services: {
      requestRuntimePermission: async (request) => {
        try {
          return requestStudioAutomationPermission(
            options.mindRoot,
            job,
            request,
            options.now?.() ?? new Date(),
          );
        } catch (error) {
          if (error instanceof StudioAutomationApprovalRequiredError) {
            approvalError = error;
            if (error.created) {
              await (options.notifyApproval ?? notifyStudioAutomationApprovalViaFeishu)({
                mindRoot: options.mindRoot,
                approvalId: error.approvalId,
                ...(options.approvalConfigPath ? { configPath: options.approvalConfigPath } : {}),
                ...(options.now ? { now: options.now } : {}),
              }).catch(() => undefined);
            }
          }
          throw error;
        }
      },
      requestUserQuestion: async () => ({
        answers: [],
        cancelled: true,
        error: 'Automation runs cannot answer interactive questions.',
      }),
    },
  });

  if (approvalError) throw approvalError;
  if ('error' in nativeResult && nativeResult.error instanceof Error) throw nativeResult.error;
  return { text: text.trim(), thinking: thinking.trim(), toolCalls };
}

function nativeEffort(effort: StudioAutomationJob['effort']): 'medium' | 'high' | 'xhigh' {
  if (effort === 'extra-high') return 'xhigh';
  if (effort === 'high') return 'high';
  return 'medium';
}
