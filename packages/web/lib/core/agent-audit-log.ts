import type { AgentAuditEvent as CoreAgentAuditEvent, AgentAuditInput } from '@geminilight/mindos/knowledge';
import { appendAgentAuditEvents, listAgentAuditEventsFromLog } from '@geminilight/mindos/server';

/**
 * The Web host's view of the append-only agent audit log. Storage, redaction
 * and the legacy migration all live in core (`server/handlers/audit-log.ts`);
 * this module keeps the Web call shape (one event per append) and the
 * guarantee that every event carries an action summary.
 */

export type { AgentAuditInput };
export type AgentAuditEvent = CoreAgentAuditEvent & { actionSummary: string };

export function appendAgentAuditEvent(mindRoot: string, input: AgentAuditInput): AgentAuditEvent {
  return appendAgentAuditEvents(mindRoot, [input])[0] as AgentAuditEvent;
}

export function listAgentAuditEvents(mindRoot: string, limit = 100): AgentAuditEvent[] {
  return listAgentAuditEventsFromLog(mindRoot, limit) as AgentAuditEvent[];
}
