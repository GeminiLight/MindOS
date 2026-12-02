import {
  listRuntimeSessionTranscriptAdapters,
  listRuntimeSessionTranscripts,
  resolveRuntimeSessionTranscriptTarget,
  type ExternalRuntimeSessionRecord,
} from '@geminilight/mindos/agent/runtime/adapters';

/**
 * The agent history agreement detection reads from.
 *
 * Echo's other cards draw on MindOS's own chat sessions, newest eight inside a
 * one-day window — fine for "what happened today", wrong for standing rules.
 * A rule is worth surfacing precisely because it was said outside MindOS, in a
 * terminal session MindOS never saw, possibly weeks ago. So this reads every
 * supported agent's on-disk transcripts over a longer window.
 *
 * Reading is bounded at the adapter, from file metadata, before parsing:
 * `updatedSince` skips old files and `maxSessionsPerProject` caps how much a
 * single project can contribute. On the machine this was built against the
 * Claude Code store was 5792 transcripts (1GB), 5776 of them from one batch job
 * in one project; unbounded, a refresh took 31s, bounded it takes about 1s.
 */

/**
 * Where agent history is read from when the caller does not say. Process-global
 * for the same reason the mind-root resolver is: vi.resetModules() can duplicate
 * this module, and every copy must see the override.
 *
 * The override exists because the default is the developer's real home. A route
 * test that triggered generation was reading the machine's actual Claude Code
 * and Codex transcripts — nondeterministic across machines, and private.
 */
const HISTORY_HOME_KEY = Symbol.for('mindos.web.agentHistoryHome');
type HistoryHomeRegistry = { [HISTORY_HOME_KEY]?: () => string | undefined };

/** Returns the previous resolver so a test can put it back. */
export function setAgentHistoryHomeForTests(
  resolve: (() => string | undefined) | null,
): (() => string | undefined) | null {
  const registry = globalThis as HistoryHomeRegistry;
  const previous = registry[HISTORY_HOME_KEY] ?? null;
  if (resolve) registry[HISTORY_HOME_KEY] = resolve;
  else delete registry[HISTORY_HOME_KEY];
  return previous;
}

function defaultHistoryHome(): string | undefined {
  return (globalThis as HistoryHomeRegistry)[HISTORY_HOME_KEY]?.();
}

export const DEFAULT_AGREEMENT_HISTORY_DAYS = 30;
export const DEFAULT_MAX_SESSIONS_PER_PROJECT = 20;
const PER_RUNTIME_LIMIT = 100;
const DAY_MS = 86_400_000;

export type HistorySession = {
  id: string;
  title?: string;
  createdAt?: number;
  updatedAt?: number;
  messages: Array<{ role: string; content: string }>;
  defaultAgentRuntime: { name: string };
};

export type ReadHistorySessionsOptions = {
  now?: Date;
  windowDays?: number;
  maxSessionsPerProject?: number;
  homeDir?: string;
  /** Injection seam for tests; defaults to the adapter registry. */
  listSessions?: typeof listRuntimeSessionTranscripts;
};

export async function readHistorySessionsForAgreements(
  options: ReadHistorySessionsOptions = {},
): Promise<HistorySession[]> {
  const now = options.now ?? new Date();
  const windowDays = positiveOr(options.windowDays, DEFAULT_AGREEMENT_HISTORY_DAYS);
  const maxSessionsPerProject = positiveOr(options.maxSessionsPerProject, DEFAULT_MAX_SESSIONS_PER_PROJECT);
  const listSessions = options.listSessions ?? listRuntimeSessionTranscripts;
  const updatedSince = now.getTime() - windowDays * DAY_MS;
  const homeDir = options.homeDir ?? defaultHistoryHome();

  // Only stores whose transcripts are known to be readable and durable; an
  // unverified adapter returns nothing by design and would just add latency.
  const adapters = listRuntimeSessionTranscriptAdapters()
    .filter((adapter) => adapter.status === 'supported' && adapter.durable);

  const perAdapter = await Promise.all(adapters.map(async (adapter) => {
    try {
      const records = await listSessions({
        runtimeId: adapter.id,
        limit: PER_RUNTIME_LIMIT,
        updatedSince,
        maxSessionsPerProject,
        ...(homeDir ? { homeDir } : {}),
      });
      const runtimeName = resolveRuntimeSessionTranscriptTarget(adapter.id)?.runtime.name ?? adapter.id;
      return records.map((record) => toHistorySession(record, runtimeName)).filter(isPresent);
    } catch {
      // One unreadable store (permissions, a vendor format change) must not
      // hide the history every other agent left behind.
      return [];
    }
  }));

  return perAdapter.flat();
}

function toHistorySession(record: ExternalRuntimeSessionRecord, runtimeName: string): HistorySession | null {
  const messages = (record.turns ?? [])
    .filter((turn) => typeof turn.content === 'string' && turn.content.trim().length > 0)
    .map((turn) => ({ role: turn.role, content: turn.content }));
  if (messages.length === 0) return null;

  const createdAt = toEpochMs(record.createdAt);
  const updatedAt = toEpochMs(record.updatedAt) ?? createdAt;
  return {
    // Namespaced by store: two harnesses can mint the same id, and treating them
    // as one session would undercount cross-session repetition.
    id: `${record.transcriptSource}:${record.id}`,
    ...(typeof record.title === 'string' && record.title.trim() ? { title: record.title.trim() } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    messages,
    defaultAgentRuntime: { name: runtimeName },
  };
}

function toEpochMs(value: string | number | undefined): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function isPresent<T>(value: T | null): value is T {
  return value !== null;
}
