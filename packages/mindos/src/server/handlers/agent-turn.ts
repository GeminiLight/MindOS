import {
  MINDOS_SSE_HEADERS,
  type MindOSSSEvent,
} from '../../agent/turn/index.js';
import {
  normalizeMindosAgentSessionTurnBody,
  parseMindosAgentTurnRequest,
  type MindosAgentTurnRequest,
} from '../../agent/turn/request.js';
import { MindosTurnRequestError } from '../../agent/turn/request-error.js';

/**
 * Product Server handler for `POST /api/agent/sessions/:sessionId/turns`.
 *
 * Thin shell over the shared turn-request contract in `agent/turn/request.ts`
 * (single source with the Next host route; spec-runtime-lane-contract). The
 * Product Server provides an executable default backed by the shared runtime
 * lanes. Hosts can inject their own preparation and projection services.
 */

export type {
  MindosAgentRuntimeKind,
  MindosAgentTurnMessage,
  MindosAgentTurnRequest,
  MindosSelectedRuntime,
} from '../../agent/turn/request.js';

export type AgentTurnStreamHandlerServices = {
  agentTurnStream(input: MindosAgentTurnRequest): AsyncIterable<MindOSSSEvent>;
};

export type AgentTurnStreamHandlerResult =
  | { ok: true; status: 200; headers: Record<string, string>; body: AsyncIterable<MindOSSSEvent> }
  | { ok: false; status: number; body: { error: string } };

function invalidRequest(message: string): AgentTurnStreamHandlerResult {
  return { ok: false, status: 400, body: { error: message } };
}

export function handleAgentTurnStream(
  body: unknown,
  services: AgentTurnStreamHandlerServices,
): AgentTurnStreamHandlerResult {
  const parsed = parseMindosAgentTurnRequest(body);
  if (!parsed.ok) return invalidRequest(parsed.message);

  return {
    ok: true,
    status: 200,
    headers: MINDOS_SSE_HEADERS,
    body: services.agentTurnStream(parsed.body),
  };
}

/**
 * A turn that cannot start (MindosTurnRequestError, thrown before any work)
 * becomes an HTTP error instead of a 200 stream. Such errors surface on the
 * stream's first pull right away; anything slower than that is a running turn,
 * so the response starts at once and keeps its heartbeat, and a later failure
 * stays an SSE error frame. The stream is returned intact, first event included.
 */
export async function startAgentTurnResponse(
  result: AgentTurnStreamHandlerResult,
): Promise<{ status: number; headers?: Record<string, string>; body: unknown }> {
  if (!result.ok) return { status: result.status, body: result.body };
  const iterator = result.body[Symbol.asyncIterator]();
  const first = iterator.next();
  const STARTED = Symbol('started');
  const early = await Promise.race([
    first.then((value) => ({ value }), (error: unknown) => ({ error })),
    new Promise<typeof STARTED>((resolve) => setTimeout(() => resolve(STARTED), 0)),
  ]);
  if (early !== STARTED && 'error' in early && early.error instanceof MindosTurnRequestError) {
    return { status: early.error.status, body: early.error.toBody() };
  }
  async function* stream(): AsyncGenerator<MindOSSSEvent> {
    try {
      let next = await first;
      while (!next.done) {
        yield next.value;
        next = await iterator.next();
      }
    } finally {
      // The client left (or the stream ended): let the producer clean up.
      await iterator.return?.();
    }
  }
  return { status: 200, headers: result.headers, body: stream() };
}

export function handleAgentSessionTurnStream(
  sessionId: string,
  body: unknown,
  services: AgentTurnStreamHandlerServices,
): AgentTurnStreamHandlerResult {
  const normalized = normalizeMindosAgentSessionTurnBody(body, sessionId);
  if (!normalized.ok) return invalidRequest(normalized.message);
  return handleAgentTurnStream(normalized.body, services);
}
