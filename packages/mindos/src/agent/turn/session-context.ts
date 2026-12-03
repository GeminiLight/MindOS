/**
 * Session WorkDir / context-selection normalization (moved from
 * packages/web/lib/session-context.ts so both hosts share one rule set).
 *
 * Browser-safe: no Node imports. Web UI components reach this through the
 * `@geminilight/mindos/agent/turn/session-context` subpath; the filesystem
 * resolver that validates the result against the mind root lives in
 * `server/session-context.ts`.
 */
import type {
  MindosContextAssistantRef,
  MindosContextSpaceRef,
} from './request.js';

export const MAX_CONTEXT_SPACES = 8;
export const MAX_CONTEXT_ASSISTANTS = 6;

export type MindosSessionWorkDirSource = 'mind-root' | 'project-default' | 'runtime-binding' | 'manual';

/** A normalized WorkDir: unlike the raw request shape, `source` is always set. */
export type MindosNormalizedSessionWorkDir = {
  path?: string;
  label?: string;
  source: MindosSessionWorkDirSource;
  updatedAt?: number;
};

export type MindosNormalizedContextAssistantRef = MindosContextAssistantRef & {
  kind: NonNullable<MindosContextAssistantRef['kind']>;
};

export type MindosNormalizedSessionContextSelection = {
  version: 1;
  spaces: MindosContextSpaceRef[];
  assistants: MindosNormalizedContextAssistantRef[];
  updatedAt?: number;
};

type SessionBindingLike = { externalSessionId?: string; cwd?: string } | null | undefined;

/** The session fields these helpers read; a Web `ChatSession` is one. */
export type MindosSessionContextHost = {
  workDir?: unknown;
  contextSelection?: unknown;
  messages?: readonly unknown[];
  runtimeSessionBinding?: SessionBindingLike;
  externalAgentBinding?: SessionBindingLike;
};

const WORKDIR_SOURCES = new Set<MindosSessionWorkDirSource>([
  'mind-root',
  'project-default',
  'runtime-binding',
  'manual',
]);

const ASSISTANT_KINDS = new Set<NonNullable<MindosContextAssistantRef['kind']>>([
  'assistant',
  'agent',
  'skill',
  'team',
]);

const ASSISTANT_SOURCES = new Set<NonNullable<MindosContextAssistantRef['source']>>([
  'local-assistant',
  'builtin',
  'project-default',
  'manual',
]);

const SPACE_SOURCES = new Set<NonNullable<MindosContextSpaceRef['source']>>([
  'filesystem',
  'project-default',
  'manual',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown, max = 240): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function cleanSpacePath(value: unknown): string | undefined {
  const raw = cleanString(value, 400);
  if (!raw) return undefined;
  return raw.replace(/\\/g, '/').trim() || undefined;
}

function cleanAssistantId(value: unknown): string | undefined {
  const raw = cleanString(value, 120);
  if (!raw) return undefined;
  return raw.toLowerCase();
}

function cleanTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
}

export function defaultSessionWorkDir(updatedAt?: number): MindosNormalizedSessionWorkDir {
  return {
    source: 'mind-root',
    label: 'Mind root',
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export function defaultSessionContextSelection(updatedAt?: number): MindosNormalizedSessionContextSelection {
  return {
    version: 1,
    spaces: [],
    assistants: [],
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export function normalizeSessionWorkDirForClient(input: unknown, now?: number): MindosNormalizedSessionWorkDir {
  if (!isRecord(input)) return defaultSessionWorkDir(now);
  const sourceRaw = cleanString(input.source, 80);
  const source: MindosSessionWorkDirSource = sourceRaw && WORKDIR_SOURCES.has(sourceRaw as MindosSessionWorkDirSource)
    ? sourceRaw as MindosSessionWorkDirSource
    : 'mind-root';
  const path = cleanString(input.path, 1200);
  const label = cleanString(input.label, 160);
  const updatedAt = cleanTimestamp(input.updatedAt) ?? now;
  return {
    source,
    ...(path ? { path } : {}),
    ...(label ? { label } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function normalizeSpaceRef(input: unknown): MindosContextSpaceRef | null {
  if (!isRecord(input)) return null;
  const path = cleanSpacePath(input.path);
  if (!path) return null;
  const sourceRaw = cleanString(input.source, 80);
  const source = sourceRaw && SPACE_SOURCES.has(sourceRaw as NonNullable<MindosContextSpaceRef['source']>)
    ? sourceRaw as NonNullable<MindosContextSpaceRef['source']>
    : undefined;
  const label = cleanString(input.label, 160);
  const icon = cleanString(input.icon, 40);
  return {
    path,
    ...(label ? { label } : {}),
    ...(icon ? { icon } : {}),
    ...(source ? { source } : {}),
  };
}

function normalizeAssistantRef(input: unknown): MindosNormalizedContextAssistantRef | null {
  if (!isRecord(input)) return null;
  const id = cleanAssistantId(input.id);
  if (!id) return null;
  const kindRaw = cleanString(input.kind, 80);
  const sourceRaw = cleanString(input.source, 80);
  const kind = kindRaw && ASSISTANT_KINDS.has(kindRaw as NonNullable<MindosContextAssistantRef['kind']>)
    ? kindRaw as NonNullable<MindosContextAssistantRef['kind']>
    : 'assistant';
  const source = sourceRaw && ASSISTANT_SOURCES.has(sourceRaw as NonNullable<MindosContextAssistantRef['source']>)
    ? sourceRaw as NonNullable<MindosContextAssistantRef['source']>
    : undefined;
  const name = cleanString(input.name, 160);
  return {
    id,
    kind,
    ...(name ? { name } : {}),
    ...(source ? { source } : {}),
  };
}

export function normalizeSessionContextSelectionForClient(input: unknown, now?: number): MindosNormalizedSessionContextSelection {
  const record = isRecord(input) ? input : {};
  const spaces: MindosContextSpaceRef[] = [];
  const seenSpaces = new Set<string>();
  for (const item of Array.isArray(record.spaces) ? record.spaces : []) {
    const normalized = normalizeSpaceRef(item);
    if (!normalized || seenSpaces.has(normalized.path)) continue;
    seenSpaces.add(normalized.path);
    spaces.push(normalized);
    if (spaces.length >= MAX_CONTEXT_SPACES) break;
  }

  const assistants: MindosNormalizedContextAssistantRef[] = [];
  const seenAssistants = new Set<string>();
  for (const item of Array.isArray(record.assistants) ? record.assistants : []) {
    const normalized = normalizeAssistantRef(item);
    if (!normalized || seenAssistants.has(normalized.id)) continue;
    seenAssistants.add(normalized.id);
    assistants.push(normalized);
    if (assistants.length >= MAX_CONTEXT_ASSISTANTS) break;
  }

  const updatedAt = cleanTimestamp(record.updatedAt) ?? now;
  return {
    version: 1,
    spaces,
    assistants,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export function getRuntimeBindingCwd(session: Pick<MindosSessionContextHost, 'runtimeSessionBinding' | 'externalAgentBinding'>): string | undefined {
  return session.runtimeSessionBinding?.cwd?.trim()
    || session.externalAgentBinding?.cwd?.trim()
    || undefined;
}

export function getEffectiveSessionWorkDir(
  session: Pick<MindosSessionContextHost, 'workDir' | 'runtimeSessionBinding' | 'externalAgentBinding'>,
): MindosNormalizedSessionWorkDir {
  const bindingCwd = getRuntimeBindingCwd(session);
  if (bindingCwd) {
    const updatedAt = isRecord(session.workDir) ? cleanTimestamp(session.workDir.updatedAt) : undefined;
    return {
      source: 'runtime-binding',
      path: bindingCwd,
      label: bindingCwd.split(/[\\/]/).filter(Boolean).pop() ?? bindingCwd,
      updatedAt,
    };
  }
  return normalizeSessionWorkDirForClient(session.workDir);
}

export function getEffectiveSessionContextSelection(
  session: Pick<MindosSessionContextHost, 'contextSelection'>,
): MindosNormalizedSessionContextSelection {
  return normalizeSessionContextSelectionForClient(session.contextSelection);
}

export function canEditSessionWorkDir(
  session: Pick<MindosSessionContextHost, 'messages' | 'runtimeSessionBinding' | 'externalAgentBinding'>,
  options: { hasLiveRun?: boolean } = {},
): boolean {
  return (
    (session.messages?.length ?? 0) === 0
    && !session.runtimeSessionBinding?.externalSessionId?.trim()
    && !session.externalAgentBinding?.externalSessionId?.trim()
    && !options.hasLiveRun
  );
}
