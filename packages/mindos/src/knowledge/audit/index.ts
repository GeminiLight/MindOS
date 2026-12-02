/**
 * Shared record types for the content-change log and the agent audit log.
 *
 * The stores live in the server layer: `server/handlers/change-log-store.ts`
 * (SQLite) and `server/handlers/audit-log.ts` (JSONL). Only the record shapes
 * live here so knowledge-layer and Web consumers can type against them without
 * importing upward.
 */

// ============================================================================
// Content Changes
// ============================================================================

export type ContentChangeSource = 'user' | 'agent' | 'system';

export interface ContentChangeEvent {
  id: string;
  ts: string;
  op: string;
  path: string;
  source: ContentChangeSource;
  summary: string;
  agentName?: string;
  before?: string;
  after?: string;
  beforePath?: string;
  afterPath?: string;
  truncated?: boolean;
}

export interface ContentChangeInput {
  op: string;
  path: string;
  source: ContentChangeSource;
  summary: string;
  agentName?: string;
  before?: string;
  after?: string;
  beforePath?: string;
  afterPath?: string;
}

export interface ContentChangeSummary {
  unreadCount: number;
  totalCount: number;
  lastSeenAt: string | null;
  latest: ContentChangeEvent | null;
}

// ============================================================================
// Agent Audit Log
// ============================================================================

export interface AgentAuditEvent {
  id: string;
  ts: string;
  tool: string;
  params: Record<string, unknown>;
  result: 'ok' | 'error';
  actionSummary?: string;
  message?: string;
  durationMs?: number;
  agentName?: string;
  rawDebug?: Record<string, unknown>;
  op?: 'append' | 'legacy_agent_audit_md_import';
}

export interface AgentAuditInput {
  ts: string;
  tool: string;
  params: Record<string, unknown>;
  result: 'ok' | 'error';
  actionSummary?: string;
  message?: string;
  durationMs?: number;
  agentName?: string;
  debugCapture?: 'none' | 'redacted_raw';
}
