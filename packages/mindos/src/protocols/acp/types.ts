/**
 * ACP (Agent Client Protocol) — Core Types for MindOS ACP integration.
 * ACP uses JSON-RPC 2.0 over stdio (subprocess model), not HTTP.
 * Sessions are stateful with prompt turns, tool calls, and streaming updates.
 * Reference: https://agentclientprotocol.com
 */

/* ── Transport ────────────────────────────────────────────────────────── */

/** How an ACP agent is spawned */
export type AcpTransportType = 'stdio' | 'npx' | 'uvx' | 'binary';

/** ACP adapter connection surface declared by an adapter manifest. */
export type AcpAdapterConnectionType = 'stdio' | 'cli' | 'http' | 'sse';

/** Durable output kinds an ACP adapter can declare for MindOS artifact/readiness projections. */
export type AcpAdapterOutputKind = 'text' | 'diff' | 'checkpoint' | 'artifact' | 'branch' | 'pr';

/** Non-secret output contract metadata declared by an ACP adapter manifest or user config. */
export interface AcpAdapterOutputCapabilities {
  kinds: AcpAdapterOutputKind[];
  fileChanges?: boolean;
  artifacts?: boolean;
  checkpoints?: boolean;
  branches?: boolean;
  pullRequests?: boolean;
}

/* ── ContentBlock (ACP prompt format) ─────────────────────────────────── */

export type AcpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string }
  | { type: 'resource_link'; uri: string; name: string }
  | { type: 'resource'; resource: { uri: string; text?: string; blob?: string } };

/* ── Tool-call content (ACP `ToolCallContent`) ────────────────────────── */

/**
 * A file modification an Agent reports inside a tool call. ACP sends `oldText:
 * null` for a newly created file; we normalize that to an empty string so every
 * consumer can diff two strings without a null check.
 */
export interface AcpToolCallDiffBlock {
  type: 'diff';
  path: string;
  oldText: string;
  newText: string;
  /** Set when either side was clipped by the size caps below. */
  truncated?: boolean;
}

/**
 * Diffs are persisted with the chat session, so an agent rewriting a large file
 * must not be able to blow up the store. Both caps are deliberately generous
 * enough for ordinary source edits.
 */
export const ACP_TOOL_CALL_DIFF_MAX_TEXT = 64 * 1024;
export const ACP_TOOL_CALL_DIFF_MAX_COUNT = 20;

export type AcpToolCallContentBlock = AcpContentBlock | AcpToolCallDiffBlock;

/* ── Usage (ACP `usage_update`) ───────────────────────────────────────── */

/** Context consumption and cumulative spend an Agent reports for a session. */
export interface AcpSessionUsage {
  usedTokens: number;
  contextWindow: number;
  cost?: { amount: number; currency: string };
}

/* ── StopReason ───────────────────────────────────────────────────────── */

export type AcpStopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled';

/* ── Modes & Config ───────────────────────────────────────────────────── */

export interface AcpMode {
  id: string;
  name: string;
  description?: string;
}

export interface AcpConfigOptionEntry {
  id: string;
  label: string;
  description?: string;
  group?: string;
}

export interface AcpConfigOption {
  type: 'select';
  configId: string;
  category: 'mode' | 'model' | 'thought_level' | 'other' | string;
  label?: string;
  description?: string;
  currentValue: string;
  options: AcpConfigOptionEntry[];
}

export interface AcpAvailableCommand {
  id: string;
  name: string;
  inputHint?: string;
  description?: string;
}

/* ── Auth ──────────────────────────────────────────────────────────────── */

export interface AcpAuthMethod {
  id: string;
  name: string;
  description?: string;
}

/* ── Capabilities ─────────────────────────────────────────────────────── */

export interface AcpPromptCapabilities {
  audio?: boolean;
  embeddedContext?: boolean;
  image?: boolean;
}

export interface AcpMcpCapabilities {
  stdio?: boolean;
  http?: boolean;
  sse?: boolean;
  acp?: boolean;
}

export interface AcpSessionCapabilities {
  list?: boolean;
  delete?: boolean;
  resume?: boolean;
  fork?: boolean;
  close?: boolean;
}

export function isAcpCapabilitySupported(value: unknown): boolean {
  return value === true || (!!value && typeof value === 'object' && !Array.isArray(value));
}

/** What the agent declares it supports (from initialize response). */
export interface AcpAgentCapabilities {
  loadSession?: boolean;
  mcpCapabilities?: AcpMcpCapabilities;
  promptCapabilities?: AcpPromptCapabilities;
  sessionCapabilities?: AcpSessionCapabilities;
}

/** What MindOS declares as a client (sent in initialize request). */
export interface AcpClientCapabilities {
  fs?: { readTextFile?: boolean; writeTextFile?: boolean };
  terminal?: boolean;
}

/* ── Session ──────────────────────────────────────────────────────────── */

export type AcpSessionState = 'idle' | 'active' | 'error';

export interface AcpSession {
  id: string;
  agentId: string;
  /** Permission policy the agent process enforces; a pooled session is reused only under the same one. */
  permissionMode?: 'readonly' | 'ask' | 'auto' | 'full';
  /** Hash of how the agent process was launched; a pooled session is reused only when the next turn matches it. */
  launchFingerprint?: string;
  /** Session ID assigned by the agent — used in all JSON-RPC calls to the agent. */
  agentSessionId?: string;
  state: AcpSessionState;
  cwd?: string;
  createdAt: string;
  lastActivityAt: string;
  /** Agent capabilities from initialize response */
  agentCapabilities?: AcpAgentCapabilities;
  /** Modes available from session/new or session/load response */
  modes?: AcpMode[];
  /** Config options from session/new or session/load response */
  configOptions?: AcpConfigOption[];
  /** Current mode observed from session/new, session/load, or session/update */
  currentModeId?: string;
  /** Slash-style commands observed from session/update */
  availableCommands?: AcpAvailableCommand[];
  /** Tool calls observed during prompt turns */
  toolCalls?: AcpToolCallFull[];
  /** Last session title/timestamp update observed from the agent */
  sessionInfo?: { title?: string; updatedAt?: string };
  /** Optional transcript/history fields when an ACP adapter exposes them. */
  title?: string;
  preview?: string;
  messages?: unknown[];
  turns?: unknown[];
  messageCount?: number;
  turnCount?: number;
  /** Permission requests observed through the ACP client bridge */
  permissionEvents?: AcpPermissionEvent[];
  /** Auth methods from initialize response */
  authMethods?: AcpAuthMethod[];
  /** MCP servers inherited into this ACP session; secrets are intentionally not retained. */
  mcpServers?: AcpSessionMcpServerSummary[];
}

/** Lightweight session info returned by session/list. */
export interface AcpSessionInfo {
  sessionId: string;
  title?: string;
  preview?: string;
  cwd?: string;
  createdAt?: string;
  updatedAt?: string;
  status?: string;
  messages?: unknown[];
  turns?: unknown[];
  messageCount?: number;
  turnCount?: number;
  [key: string]: unknown;
}

/* ── Prompt ────────────────────────────────────────────────────────────── */

export interface AcpPromptResponse {
  sessionId: string;
  text: string;
  done: boolean;
  stopReason?: AcpStopReason;
  toolCalls?: AcpToolCall[];
  metadata?: Record<string, unknown>;
}

/* ── ToolCall (full ACP model) ────────────────────────────────────────── */

export type AcpToolCallKind =
  | 'read' | 'edit' | 'delete' | 'move' | 'search'
  | 'execute' | 'think' | 'fetch' | 'switch_mode' | 'other';

export type AcpToolCallStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface AcpToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** Full tool call with status, kind, and content — used in session updates. */
export interface AcpToolCallFull {
  toolCallId: string;
  title?: string;
  kind?: AcpToolCallKind;
  status: AcpToolCallStatus;
  rawInput?: string;
  rawOutput?: string;
  content?: AcpToolCallContentBlock[];
  locations?: { path: string; line?: number }[];
}

export interface AcpToolResult {
  callId: string;
  result: string;
  isError?: boolean;
}

/* ── Plan ──────────────────────────────────────────────────────────────── */

export type AcpPlanEntryStatus = 'pending' | 'in_progress' | 'completed';
export type AcpPlanEntryPriority = 'high' | 'medium' | 'low';

export interface AcpPlanEntry {
  content: string;
  status: AcpPlanEntryStatus;
  priority: AcpPlanEntryPriority;
}

export interface AcpPlan {
  entries: AcpPlanEntry[];
}

/* ── Session Updates (streaming) — Full ACP spec ──────────────────────── */

export type AcpUpdateType =
  | 'user_message_chunk'
  | 'agent_message_chunk'
  | 'agent_thought_chunk'
  | 'tool_call'
  | 'tool_call_update'
  | 'plan'
  | 'available_commands_update'
  | 'current_mode_update'
  | 'config_option_update'
  | 'session_info_update'
  | 'usage_update'
  | 'permission_request'
  | 'permission_resolved'
  // Legacy compat (mapped internally)
  | 'text'
  | 'tool_result'
  | 'done'
  | 'error';

export interface AcpSessionUpdate {
  sessionId: string;
  type: AcpUpdateType;
  /** Text content for message chunk types */
  text?: string;
  /** Structured tool call data */
  toolCall?: AcpToolCallFull;
  /** Tool result (legacy) */
  toolResult?: AcpToolResult;
  /** Plan entries */
  plan?: AcpPlan;
  /** Available commands (opaque to client) */
  availableCommands?: unknown[];
  /** Current mode ID */
  currentModeId?: string;
  /** Updated config options */
  configOptions?: AcpConfigOption[];
  /** Session info update */
  sessionInfo?: { title?: string; updatedAt?: string };
  /** Context consumption and cumulative cost for the session */
  usage?: AcpSessionUsage;
  /** Permission request/resolution surfaced by the ACP client bridge */
  permission?: AcpPermissionEvent;
  /** Error message */
  error?: string;
}

/* ── Permission ───────────────────────────────────────────────────────── */

export type AcpPermissionOutcome = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';

export type AcpPermissionEventStatus = 'pending' | 'resolved';

export interface AcpPermissionOption {
  id: string;
  label: string;
  kind: AcpPermissionOutcome;
}

export interface AcpPermissionEvent {
  requestId: string;
  sessionId: string;
  toolCallId: string;
  toolName: string;
  status: AcpPermissionEventStatus;
  options: AcpPermissionOption[];
  selectedOptionId?: string;
  outcome?: AcpPermissionOutcome | 'cancelled';
  requestedAt: string;
  resolvedAt?: string;
  /** Why MindOS resolved the request without a user answer (e.g. the wait expired). */
  reason?: string;
}

export type AcpSessionSnapshotFactSource =
  | 'declared'
  | 'observed'
  | 'inferred'
  | 'unavailable';

export interface AcpSessionControlSnapshot {
  status: 'available' | 'unavailable';
  source: AcpSessionSnapshotFactSource;
  configId?: string;
  currentValue?: string;
  options: AcpConfigOptionEntry[];
}

export interface AcpSessionToolSummary {
  total: number;
  pending: number;
  inProgress: number;
  completed: number;
  failed: number;
}

export interface AcpSessionSnapshot {
  schemaVersion: 1;
  sessionId: string;
  agentId: string;
  agentSessionId?: string;
  state: AcpSessionState;
  cwd?: string;
  createdAt: string;
  lastActivityAt: string;
  agentCapabilities?: AcpAgentCapabilities;
  authMethods: AcpAuthMethod[];
  modes: AcpMode[];
  currentModeId?: string;
  configOptions: AcpConfigOption[];
  controls: {
    model: AcpSessionControlSnapshot;
    mode: AcpSessionControlSnapshot;
    thoughtLevel: AcpSessionControlSnapshot;
  };
  availableCommands: AcpAvailableCommand[];
  toolCalls: AcpToolCallFull[];
  toolSummary: AcpSessionToolSummary;
  permissionEvents: AcpPermissionEvent[];
  pendingPermissions: AcpPermissionEvent[];
  sessionInfo?: { title?: string; updatedAt?: string };
  mcpServers: AcpSessionMcpServerSummary[];
}

export interface AcpSessionMcpServerSummary {
  name: string;
  type: 'stdio' | 'http' | 'sse' | 'acp';
}

/* ── Registry ─────────────────────────────────────────────────────────── */

/** An entry from the ACP registry (registry.json) */
export interface AcpRegistryEntry {
  id: string;
  name: string;
  description: string;
  version?: string;
  transport: AcpTransportType;
  command: string;
  /** npm package name for npx-based agents (e.g. "@google/gemini-cli") */
  packageName?: string;
  args?: string[];
  env?: Record<string, string>;
  tags?: string[];
  homepage?: string;
}

/** Parsed registry response */
export interface AcpRegistry {
  version: string;
  agents: AcpRegistryEntry[];
  fetchedAt: string;
}

/* ── Error Codes ──────────────────────────────────────────────────────── */

export const ACP_ERRORS = {
  SESSION_NOT_FOUND: { code: -32001, message: 'Session not found' },
  SESSION_BUSY: { code: -32002, message: 'Session is busy' },
  AGENT_NOT_FOUND: { code: -32003, message: 'Agent not found in registry' },
  SPAWN_FAILED: { code: -32004, message: 'Failed to spawn agent process' },
  TRANSPORT_ERROR: { code: -32005, message: 'Transport error' },
  AUTH_REQUIRED: { code: -32000, message: 'Authentication required' },
  RESOURCE_NOT_FOUND: { code: -32006, message: 'Resource not found' },
  PARSE_ERROR: { code: -32700, message: 'Parse error' },
  INVALID_REQUEST: { code: -32600, message: 'Invalid request' },
  METHOD_NOT_FOUND: { code: -32601, message: 'Method not found' },
  INVALID_PARAMS: { code: -32602, message: 'Invalid params' },
  INTERNAL_ERROR: { code: -32603, message: 'Internal error' },
} as const;
