import {
  DREAMING_ASSISTANT_ID,
  buildAssistantAgentTurnRequestBody,
  buildDreamingAssistantRunPrompt,
  getAssistantPermissionMode,
  getDefaultAssistantPrompt,
  isRegisteredAssistantRun,
  type AssistantRunAgentMode,
  type AssistantRunAttachment,
  type AssistantRunMessage,
  type AssistantRunPermissionMode,
} from '../../agent/assistants/index.js';
import {
  createMindosActiveAssistantPrompt,
  createMindosActiveAssistantPromptFromMarkdown,
  type MindosActiveAssistantPrompt,
} from '../../agent/prompt/assistant-prompt.js';
import { MINDOS_SSE_HEADERS, type MindOSSSEvent } from '../../agent/turn/index.js';
import { json, type MindosServerResponse } from '../response.js';
import { listLocalAssistants, type MindosAssistantLibraryItem } from './assistants.js';

/**
 * `POST /api/assistant-runs`: turn an assistant-run request (an assistant id
 * plus optional messages / Dreaming scope) into an agent turn body and the
 * assistant the turn runs as.
 *
 * Resolution is shared; execution is per host. The Product Server route hands
 * the result to `services.agentTurnStream(turnBody, { activeAssistant })`; the
 * Next host calls `resolveAssistantRun` and runs the same body through its own
 * turn runner (it needs the live Next request for headers and abort), the same
 * split the `/api/agent/sessions/[sessionId]/turns` stream adapter uses.
 *
 * The resolved assistant wins over the assistant-file lookup in the turn
 * service, which is what lets built-in assistants without a file
 * (`inbox-organizer`, `dreaming`, Echo) run at all.
 */

export type AssistantRunErrorCode =
  | 'INVALID_ASSISTANT_ID'
  | 'INVALID_MESSAGES'
  | 'INVALID_SPACE'
  | 'INVALID_RUNTIME_OPTIONS'
  | 'INVALID_AGENT_MODE'
  | 'INVALID_PERMISSION_MODE';

export type AssistantRunErrorBody = { ok: false; error: { code: AssistantRunErrorCode; message: string } };

export type AssistantRunResolution =
  | { ok: true; turnBody: Record<string, unknown>; activeAssistant: MindosActiveAssistantPrompt }
  | { ok: false; status: 400; body: AssistantRunErrorBody };

export type ResolveAssistantRunOptions = {
  mindRoot: string;
  /** Defaults to the assistant files under the mind root; injectable for hosts and tests. */
  listLocalAssistants?: (mindRoot: string) => Array<Pick<MindosAssistantLibraryItem, 'id'> & Partial<MindosAssistantLibraryItem>>;
};

export type AssistantRunHandlerServices = {
  mindRoot: string;
  agentTurnStream(input: unknown, extras?: { activeAssistant?: MindosActiveAssistantPrompt }): AsyncIterable<MindOSSSEvent>;
};

class AssistantRunError extends Error {
  constructor(readonly code: AssistantRunErrorCode, message: string) {
    super(message);
    this.name = 'AssistantRunError';
  }
}

const SAFE_ASSISTANT_ID = /^[a-z0-9][a-z0-9-]*$/;
const ASSISTANT_RUNTIME_OPTION_FIELDS: ReadonlySet<string> = new Set(['reasoningEffort', 'modelOverride']);
/** Request-context fields copied onto the turn body verbatim; the turn request parser validates them. */
const TURN_CONTEXT_FIELDS = [
  'currentFile',
  'attachedFiles',
  'selectedAcpAgent',
  'selectedRuntime',
  'runtimeBinding',
  'workDir',
  'contextSelection',
  'agentOptions',
  'chatSessionId',
] as const;

export function resolveAssistantRun(body: unknown, options: ResolveAssistantRunOptions): AssistantRunResolution {
  try {
    const record = objectBody(body);
    const assistantId = normalizeAssistantId(record.assistantId);
    if (!assistantId) throw new AssistantRunError('INVALID_ASSISTANT_ID', 'Invalid assistant id.');
    const messages = resolveAssistantMessages(record, assistantId);
    if (messages.length === 0) {
      throw new AssistantRunError('INVALID_MESSAGES', 'Assistant Runs require at least one message.');
    }
    const activeAssistant = resolveActiveAssistantPrompt(assistantId, options);
    const turnBody = buildAssistantAgentTurnRequestBody({
      assistantId,
      messages,
      agentMode: normalizeAgentMode(record.agentMode),
      permissionMode: normalizeAssistantPermissionMode(record.permissionMode, assistantId),
      uploadedFiles: normalizeUploadedFiles(record.uploadedFiles),
      maxSteps: normalizePositiveInteger(record.maxSteps) ?? defaultAssistantMaxSteps(assistantId),
      providerOverride: normalizeOptionalString(record.providerOverride),
      modelOverride: normalizeOptionalString(record.modelOverride),
      runtimeOptions: normalizeAssistantRuntimeOptions(record.runtimeOptions),
    });
    for (const field of TURN_CONTEXT_FIELDS) {
      if (record[field] !== undefined) turnBody[field] = record[field];
    }
    return { ok: true, turnBody, activeAssistant };
  } catch (error) {
    if (!(error instanceof AssistantRunError)) throw error;
    return { ok: false, status: 400, body: { ok: false, error: { code: error.code, message: error.message } } };
  }
}

export function handleAssistantRunPost(
  body: unknown,
  services: AssistantRunHandlerServices,
): MindosServerResponse<AsyncIterable<MindOSSSEvent> | AssistantRunErrorBody> {
  const resolved = resolveAssistantRun(body, { mindRoot: services.mindRoot });
  if (!resolved.ok) return json(resolved.body, { status: resolved.status });
  return {
    status: 200,
    headers: MINDOS_SSE_HEADERS,
    body: services.agentTurnStream(resolved.turnBody, { activeAssistant: resolved.activeAssistant }),
  };
}

function resolveAssistantMessages(body: Record<string, unknown>, assistantId: string): AssistantRunMessage[] {
  const messages = normalizeMessages(body.messages);
  if (messages.length > 0) return messages;
  if (assistantId === DREAMING_ASSISTANT_ID) {
    return [{
      role: 'user',
      content: buildDreamingAssistantRunPrompt({
        space: normalizeSpace(readContextSpace(body)),
        dryRun: body.dryRun === true,
      }),
    }];
  }
  return [];
}

function defaultAssistantMaxSteps(assistantId: string): number | undefined {
  return assistantId === DREAMING_ASSISTANT_ID ? 16 : undefined;
}

function normalizeAssistantRuntimeOptions(value: unknown): Record<string, unknown> | undefined {
  const runtimeOptions = objectBodyOrUndefined(value);
  if (!runtimeOptions) return undefined;
  for (const key of Object.keys(runtimeOptions)) {
    if (!ASSISTANT_RUNTIME_OPTION_FIELDS.has(key)) {
      throw new AssistantRunError('INVALID_RUNTIME_OPTIONS', `Unknown field: runtimeOptions.${key}`);
    }
  }
  return runtimeOptions;
}

function normalizeAgentMode(value: unknown): AssistantRunAgentMode | undefined {
  if (value === undefined) return undefined;
  if (value === 'default' || value === 'plan' || value === 'goal') return value;
  throw new AssistantRunError('INVALID_AGENT_MODE', 'agentMode must be default, plan, or goal.');
}

function normalizeAssistantPermissionMode(value: unknown, assistantId: string): AssistantRunPermissionMode {
  if (value === undefined) return getAssistantPermissionMode(assistantId) ?? 'read';
  if (value === 'read' || value === 'ask' || value === 'auto' || value === 'full') return value;
  throw new AssistantRunError('INVALID_PERMISSION_MODE', 'permissionMode must be read, ask, auto, or full.');
}

/** Assistant file first, then the built-in default prompt, then a read-only request-only assistant. */
function resolveActiveAssistantPrompt(assistantId: string, options: ResolveAssistantRunOptions): MindosActiveAssistantPrompt {
  // An assistant run may name an id that is neither a file nor built in: it runs read-only.
  return resolveMindosAssistant(assistantId, options) ?? createMindosActiveAssistantPrompt({
    id: assistantId,
    source: 'request',
    permissionMode: 'read',
    maxPermissionMode: 'read',
  });
}

/**
 * The assistant an id names: a local assistant file, else a built-in assistant
 * (inbox organizer, dreaming, Echo …, which have no file), else null. One
 * lookup for every entry point, so `assistantId` means "this assistant runs
 * it" in assistant runs and in ordinary chat turns on every host.
 */
export function resolveMindosAssistant(assistantId: string, options: ResolveAssistantRunOptions): MindosActiveAssistantPrompt | null {
  const local = readLocalAssistant(assistantId, options);
  if (local) {
    return createMindosActiveAssistantPrompt({
      id: local.id,
      name: local.name,
      description: local.description,
      source: local.source,
      runtime: local.runtime ?? local.preferredAgent,
      model: local.model,
      permissionMode: local.permissionMode,
      maxPermissionMode: local.permissionMode,
      promptPath: local.paths?.prompt ?? local.paths?.file,
      instructions: local.prompt?.content,
      skills: local.skills,
      mcp: local.mcp,
    });
  }

  if (isRegisteredAssistantRun(assistantId)) {
    const permissionMode = getAssistantPermissionMode(assistantId) ?? 'read';
    return createMindosActiveAssistantPromptFromMarkdown({
      id: assistantId,
      markdown: getDefaultAssistantPrompt(assistantId),
      source: 'builtin-default',
      promptPath: `.mindos/assistants/${assistantId}.md`,
      maxPermissionMode: permissionMode,
    });
  }
  return null;
}

/** Default permission for a turn run by an assistant: the request's, else the assistant's, else its registered level, else ask. */
export function assistantTurnPermissionMode(
  requested: AssistantRunPermissionMode | undefined,
  assistant: MindosActiveAssistantPrompt | undefined,
  assistantId: string | undefined,
): AssistantRunPermissionMode {
  if (requested) return requested;
  const own = assistant?.permissionMode;
  if (own === 'read' || own === 'ask' || own === 'auto' || own === 'full') return own;
  return getAssistantPermissionMode(assistantId) ?? 'ask';
}

/** A broken assistant library must not block built-in runs, so lookup failures fall through to the defaults. */
function readLocalAssistant(assistantId: string, options: ResolveAssistantRunOptions) {
  try {
    const list = options.listLocalAssistants ?? listLocalAssistants;
    return list(options.mindRoot).find((assistant) => assistant.id === assistantId);
  } catch {
    return undefined;
  }
}

function objectBody(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function objectBodyOrUndefined(value: unknown): Record<string, unknown> | undefined {
  const record = objectBody(value);
  return Object.keys(record).length > 0 ? record : undefined;
}

function normalizeAssistantId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  return SAFE_ASSISTANT_ID.test(normalized) ? normalized : undefined;
}

function readContextSpace(record: Record<string, unknown>): unknown {
  return objectBody(record.context).space ?? record.space;
}

function normalizeSpace(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  if (!normalized) return undefined;
  if (normalized.split('/').some((segment) => segment === '.' || segment === '..' || segment.includes('\0'))) {
    throw new AssistantRunError('INVALID_SPACE', 'Invalid assistant run space.');
  }
  return normalized;
}

function normalizeMessages(value: unknown): AssistantRunMessage[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is AssistantRunMessage => {
    if (!item || typeof item !== 'object') return false;
    const record = item as Record<string, unknown>;
    return typeof record.role === 'string' && typeof record.content === 'string';
  });
}

function normalizeUploadedFiles(value: unknown): AssistantRunAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is AssistantRunAttachment => {
    if (!item || typeof item !== 'object') return false;
    const record = item as Record<string, unknown>;
    return typeof record.name === 'string' && typeof record.content === 'string';
  });
}

function normalizeOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function normalizePositiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}
