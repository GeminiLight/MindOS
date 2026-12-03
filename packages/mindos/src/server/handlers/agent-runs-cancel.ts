import { cancelAgentRunTree } from '../../agent/ledger/run-cancellation.js';
import { getAgentRun } from '../../agent/ledger/run-ledger.js';
import { json, type MindosServerResponse } from '../response.js';

export type AgentRunsCancelPayload =
  | { ok: true; rootRunId: string }
  | { error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * `POST /api/agent-runs/cancel`: the Stop button. Marks the run tree canceled
 * in the ledger and dispatches the cancel handlers the runtime lanes register
 * (`agent/runtime/lane-runner.ts`, subagents, ACP tools). The handler registry
 * is process-global, so a run started by either host's turn route in this
 * process is stopped here.
 *
 * `body` is `undefined` when the request body was not valid JSON.
 */
export async function handleAgentRunsCancelPost(body: unknown): Promise<MindosServerResponse<AgentRunsCancelPayload>> {
  if (body === undefined) return json({ error: 'JSON body is required' }, { status: 400 });
  if (!isRecord(body)) return json({ error: 'JSON body must be an object' }, { status: 400 });

  const rootRunId = typeof body.rootRunId === 'string' ? body.rootRunId.trim() : '';
  if (!rootRunId) return json({ error: 'rootRunId is required' }, { status: 400 });

  const record = getAgentRun(rootRunId);
  const chatSessionId = typeof body.chatSessionId === 'string' ? body.chatSessionId.trim() : '';
  if (chatSessionId && record?.chatSessionId && record.chatSessionId !== chatSessionId) {
    return json({ error: 'rootRunId does not belong to this chat session' }, { status: 404 });
  }

  await cancelAgentRunTree(rootRunId, {
    reason: 'Agent run was stopped by the user.',
    metadata: {
      canceledBy: 'user',
      source: 'agent-runs-cancel-api',
      ...(chatSessionId ? { chatSessionId } : {}),
    },
  });

  return json({ ok: true, rootRunId });
}
