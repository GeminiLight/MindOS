import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  browseNativeSessions,
  NativeSessionBrowserError,
} from '../../agent/runtime/adapters/session-transcripts/native-browser.js';
import type { ExternalRuntimeSessionRecord } from '../../agent/runtime/adapters/session-transcripts/types.js';
import { buildCodexAppServerEnv } from '../../agent/runtime/codex-env.js';
import { resolveAgentRuntimeEnvOverlay } from '../../agent/runtime/runtime-env.js';
import { compactRuntimeFailureMessage } from '../../agent/runtime/runtime-errors.js';
import * as acp from '../../protocols/acp/index.js';
import { errorResponse, json, type MindosServerResponse } from '../response.js';
import type { AgentRuntimesServices } from './agent-runtimes.js';

/**
 * Codex thread and model routes. Codex runs through the official codex-acp
 * adapter, whose ACP session id is the Codex thread id, so:
 *
 * - listing and reading threads come straight from Codex's own rollout files
 *   (the session-transcript adapter; no process is started);
 * - fork and the model list go through codex-acp;
 * - archive is a MindOS-side marker. ACP has no archive, and MindOS does not
 *   move files in the user's ~/.codex.
 *
 * The URLs and response keys (`data`, `thread`, `nextCursor`) are unchanged,
 * so the Web history panel, thread import and model picker keep working.
 */

const CODEX_AGENT_ID = 'codex-acp';
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const MAX_THREAD_LIST_LIMIT = 100;
const MODEL_CACHE_TTL_MS = 10 * 60_000;

type AcpSessionLike = { id: string; agentSessionId?: string; configOptions?: AcpConfigOptionLike[] };
type AcpConfigOptionLike = { configId: string; category?: string; currentValue?: string; options?: Array<{ id: string; label?: string; description?: string }> };

export type CodexThreadManagerServices = {
  readSettings?: AgentRuntimesServices['readSettings'];
  /** Home whose ~/.codex is read and whose ~/.mindos holds the archive marker. */
  homeDir?: string;
  /** ACP session functions; default to the protocol host. Tests inject fakes. */
  acp?: {
    createSession(agentId: string, options: acp.AcpSessionOptions): Promise<AcpSessionLike>;
    forkSession(agentId: string, sourceSessionId: string, options: acp.AcpSessionOptions): Promise<AcpSessionLike>;
    closeSession(sessionId: string, options?: { closeAgentSession?: boolean }): Promise<void>;
  };
  now?(): number;
};

export type CodexThread = ExternalRuntimeSessionRecord & { archived: boolean };
export type CodexThreadListPayload = { data: CodexThread[]; nextCursor: string | null };
export type CodexThreadReadPayload = { thread: CodexThread };
export type CodexThreadForkPayload = { thread: CodexThread };
export type CodexModelCapability = {
  id: string;
  model: string;
  displayName: string;
  isDefault: boolean;
  supportedReasoningEfforts: Array<{ reasoningEffort: string; description: string }>;
  defaultReasoningEffort: string;
};
export type CodexModelListPayload = { data: CodexModelCapability[]; nextCursor: null };

// ── Threads ─────────────────────────────────────────────────────────────

export async function handleCodexThreadsGet(
  searchParams: URLSearchParams,
  services: CodexThreadManagerServices = {},
): Promise<MindosServerResponse<CodexThreadListPayload | { error: string }>> {
  try {
    const limit = parseLimit(searchParams.get('limit'));
    if (limit instanceof Error) return badRequest(limit.message);
    const cursor = nonEmpty(searchParams.get('cursor'));
    if (cursor && !/^\d+$/.test(cursor)) return badRequest('Invalid cursor. Refresh the thread list.');
    const wantArchived = parseBoolean(searchParams.get('archived')) ?? false;
    const archived = readArchive(services);
    const homeDir = services.homeDir;
    const cwd = nonEmpty(searchParams.get('cwd'));
    const query = nonEmpty(searchParams.get('searchTerm'));

    // Archive is a MindOS marker, so it is filtered after reading. Walk the
    // transcript pages until this page is full; the cursor is the transcript
    // offset to continue from.
    const pageSize = limit ?? 30;
    const data: CodexThread[] = [];
    let offset = cursor ? Number(cursor) : 0;
    for (;;) {
      const page = await browseNativeSessions({
        // A little more than one page absorbs archived threads without reading
        // far ahead: listing cost grows with how many files it opens.
        runtimeId: 'codex', limit: Math.min(MAX_THREAD_LIST_LIMIT, pageSize + 10), ...(offset ? { cursor: String(offset) } : {}),
        ...(cwd ? { cwd } : {}), ...(query ? { query } : {}), ...(homeDir ? { homeDir } : {}),
      });
      let used = 0;
      for (const session of page.sessions) {
        if (data.length === pageSize) break;
        used += 1;
        if (archived.has(session.id) === wantArchived) data.push({ ...session, archived: wantArchived });
      }
      offset += used;
      const leftInPage = used < page.sessions.length;
      if (leftInPage) return json({ data, nextCursor: String(offset) }, { headers: NO_STORE_HEADERS });
      if (!page.nextCursor) return json({ data, nextCursor: null }, { headers: NO_STORE_HEADERS });
      if (data.length === pageSize) return json({ data, nextCursor: String(offset) }, { headers: NO_STORE_HEADERS });
    }
  } catch (error) {
    return codexErrorResponse(error);
  }
}

export async function handleCodexThreadGet(
  threadId: string,
  searchParams: URLSearchParams,
  services: CodexThreadManagerServices = {},
): Promise<MindosServerResponse<CodexThreadReadPayload | { error: string }>> {
  try {
    const id = normalizeThreadId(threadId);
    if (!id) return badRequest('Missing Codex thread id.');
    const thread = await readThread(id, services);
    const includeTurns = parseBoolean(searchParams.get('includeTurns')) ?? false;
    const { turns: _turns, ...withoutTurns } = thread;
    return json({ thread: includeTurns ? thread : withoutTurns as CodexThread }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return codexErrorResponse(error);
  }
}

export async function handleCodexThreadForkPost(
  threadId: string,
  body: unknown,
  services: CodexThreadManagerServices = {},
): Promise<MindosServerResponse<CodexThreadForkPayload | { error: string }>> {
  try {
    const id = normalizeThreadId(threadId);
    if (!id) return badRequest('Missing Codex thread id.');
    const record = isRecord(body) ? body : {};
    const source = await readThread(id, services).catch(() => null);
    const cwd = optionalString(record.cwd) ?? source?.cwd;
    if (!cwd) return badRequest('Codex fork needs the thread working directory.');
    if (!existsSync(cwd)) {
      return json({ error: `The thread's working directory no longer exists: ${cwd}` }, { status: 409, headers: NO_STORE_HEADERS });
    }
    const fns = services.acp ?? acp;
    const forked = await fns.forkSession(CODEX_AGENT_ID, id, codexSessionOptions(services, cwd));
    // The fork lives on as a Codex thread; MindOS only needed it opened once.
    await fns.closeSession(forked.id, { closeAgentSession: false });
    const forkedId = forked.agentSessionId;
    if (!forkedId) throw new Error('Codex did not return an id for the forked thread.');
    return json({
      thread: {
        id: forkedId,
        title: source?.title ?? forkedId,
        ...(source?.preview ? { preview: source.preview } : {}),
        cwd,
        updatedAt: services.now?.() ?? Date.now(),
        source: 'native-transcript',
        transcriptSource: 'codex',
        archived: false,
      },
    }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return codexErrorResponse(error);
  }
}

export async function handleCodexThreadArchivePost(
  threadId: string,
  services: CodexThreadManagerServices = {},
): Promise<MindosServerResponse<{ ok: true } | { error: string }>> {
  try {
    const id = normalizeThreadId(threadId);
    if (!id) return badRequest('Missing Codex thread id.');
    const archived = readArchive(services);
    archived.add(id);
    writeArchive(services, archived);
    return json({ ok: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return codexErrorResponse(error);
  }
}

export async function handleCodexThreadUnarchivePost(
  threadId: string,
  services: CodexThreadManagerServices = {},
): Promise<MindosServerResponse<CodexThreadReadPayload | { error: string }>> {
  try {
    const id = normalizeThreadId(threadId);
    if (!id) return badRequest('Missing Codex thread id.');
    const archived = readArchive(services);
    archived.delete(id);
    writeArchive(services, archived);
    const thread = await readThread(id, services);
    const { turns: _turns, ...withoutTurns } = thread;
    return json({ thread: withoutTurns as CodexThread }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return codexErrorResponse(error);
  }
}

async function readThread(id: string, services: CodexThreadManagerServices): Promise<CodexThread> {
  const page = await browseNativeSessions({ runtimeId: 'codex', sessionId: id, ...(services.homeDir ? { homeDir: services.homeDir } : {}) });
  const session = page.sessions[0];
  if (!session) throw new NativeSessionBrowserError('Codex thread no longer exists or cannot be read. Refresh the list.', 404);
  return { ...session, archived: readArchive(services).has(id) };
}

// ── Models ──────────────────────────────────────────────────────────────

let modelCache: { at: number; key: string; payload: CodexModelListPayload } | null = null;

export async function handleCodexModelsGet(
  services: CodexThreadManagerServices = {},
): Promise<MindosServerResponse<CodexModelListPayload | { error: string }>> {
  try {
    const now = services.now?.() ?? Date.now();
    const cwd = services.homeDir ?? homedir();
    // Keyed on the launch inputs, so a changed provider key or override refetches.
    const key = createHash('sha256').update(JSON.stringify(codexSessionOptions(services, cwd))).digest('hex');
    if (modelCache && modelCache.key === key && now - modelCache.at < MODEL_CACHE_TTL_MS) {
      return json(modelCache.payload, { headers: NO_STORE_HEADERS });
    }
    const fns = services.acp ?? acp;
    // Codex lists its models as session config options, so open a session
    // read-only, read them, and close it again (Codex keeps no thread for a
    // session that never ran a turn).
    const session = await fns.createSession(CODEX_AGENT_ID, { ...codexSessionOptions(services, cwd), permissionMode: 'readonly' });
    try {
      const payload = codexModelsFromConfigOptions(session.configOptions ?? []);
      modelCache = { at: now, key, payload };
      return json(payload, { headers: NO_STORE_HEADERS });
    } finally {
      await fns.closeSession(session.id, { closeAgentSession: true }).catch(() => {});
    }
  } catch (error) {
    return codexErrorResponse(error);
  }
}

/** codex-acp exposes `model` and `reasoning_effort` config options; the picker wants one capability per model. */
export function codexModelsFromConfigOptions(options: AcpConfigOptionLike[]): CodexModelListPayload {
  const model = options.find((option) => option.category === 'model' || option.configId === 'model');
  const effort = options.find((option) => option.category === 'thought_level' || option.configId === 'reasoning_effort');
  const efforts = (effort?.options ?? []).map((option) => ({ reasoningEffort: option.id, description: option.description ?? option.label ?? option.id }));
  const defaultEffort = effort?.currentValue ?? efforts[0]?.reasoningEffort ?? '';
  return {
    data: (model?.options ?? []).map((option) => ({
      id: option.id,
      model: option.id,
      displayName: option.label ?? option.id,
      isDefault: option.id === model?.currentValue,
      supportedReasoningEfforts: efforts,
      defaultReasoningEffort: defaultEffort,
    })),
    nextCursor: null,
  };
}

export function resetCodexModelCacheForTest(): void {
  modelCache = null;
}

// ── Shared ──────────────────────────────────────────────────────────────

/**
 * The same launch inputs a Codex chat turn uses: the user's codex-acp
 * override and runtime env, plus the Codex provider key that Codex reads from
 * the env_key named in its config.
 */
function codexSessionOptions(services: CodexThreadManagerServices, cwd: string): acp.AcpSessionOptions {
  const settings = (services.readSettings?.() ?? {}) as { acpAgents?: acp.AcpSessionOptions['overrides']; agentRuntimeEnv?: unknown };
  const overlay = resolveAgentRuntimeEnvOverlay({ settings: settings.agentRuntimeEnv as never }).overlay;
  const env = Object.fromEntries(Object.entries(buildCodexAppServerEnv({ baseEnv: {}, overrideEnv: overlay }))
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  return { cwd, ...(Object.keys(env).length ? { env } : {}), ...(settings.acpAgents ? { overrides: settings.acpAgents } : {}) };
}

function archivePath(services: CodexThreadManagerServices): string {
  return join(services.homeDir ?? homedir(), '.mindos', 'codex-archived-threads.json');
}

function readArchive(services: CodexThreadManagerServices): Set<string> {
  const file = archivePath(services);
  if (!existsSync(file)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { threads?: unknown };
    return new Set(Array.isArray(parsed.threads) ? parsed.threads.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeArchive(services: CodexThreadManagerServices, ids: Set<string>): void {
  const file = archivePath(services);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ threads: [...ids].sort() }, null, 2)}\n`);
  renameSync(temp, file);
}

function codexErrorResponse(error: unknown): MindosServerResponse<{ error: string }> {
  if (error instanceof NativeSessionBrowserError) return json({ error: error.message }, { status: error.status, headers: NO_STORE_HEADERS });
  const message = error instanceof Error ? error.message : String(error);
  return errorResponse(new Error(compactRuntimeFailureMessage(message, { runtime: 'codex', fallback: 'Codex error' })), 500);
}

function parseLimit(value: string | null): number | undefined | Error {
  const raw = nonEmpty(value);
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_THREAD_LIST_LIMIT) {
    return new Error(`limit must be an integer between 1 and ${MAX_THREAD_LIST_LIMIT}.`);
  }
  return parsed;
}

function parseBoolean(value: string | null): boolean | undefined {
  const raw = nonEmpty(value)?.toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return undefined;
}

function normalizeThreadId(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('..')) return null;
  return trimmed;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function nonEmpty(value: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function badRequest(message: string): MindosServerResponse<{ error: string }> {
  return json({ error: message }, { status: 400, headers: NO_STORE_HEADERS });
}
