import { createHash } from 'node:crypto';
import { z } from 'zod';
import { listAgentRuns } from '../../agent/ledger/run-ledger.js';
// The narrow registry, not the adapters barrel: the barrel also loads the
// MindOS pi runtime (and its prompt assets), which these routes never use.
import {
  listRuntimeSessionTranscriptAdapters,
  listRuntimeSessionTranscripts,
  resolveRuntimeSessionTranscriptTarget,
} from '../../agent/runtime/adapters/session-transcripts/registry.js';
import type { ExternalRuntimeSessionRecord } from '../../agent/runtime/adapters/session-transcripts/types.js';
import { LearningError } from '../../knowledge.js';
import type { MindosHttpServices } from '../services.js';
import { handleAgentSessionsGet } from './agent-sessions.js';

/**
 * Where Echo reads its evidence from: MindOS chat sessions (the host's
 * session store), one completed assistant reply chosen by the owner, and the
 * on-disk transcripts other agents left behind (agreement detection).
 */

/** MindOS chat sessions from the host's store (`services.agentSessionsStorePath`). */
export function readEchoAgentSessions(services: MindosHttpServices): unknown[] {
  const response = handleAgentSessionsGet({ storePath: services.agentSessionsStorePath });
  return Array.isArray(response.body) ? response.body : [];
}

export const completedSourceSelection = z.object({
  sessionId: z.string().min(1).max(200),
  messageIndex: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  messageHash: z.string().regex(/^[a-f0-9]{64}$/),
});

export const sourceHash = (value: string) => createHash('sha256').update(value).digest('hex');

type SessionMessage = { role?: unknown; content?: unknown } | null | undefined;
type CompletedSession = { id: string; title?: unknown; messages: unknown[] };

/** The selected reply, verified by hash, from a conversation that is no longer running. */
export function readCompletedReply(services: MindosHttpServices, input: z.infer<typeof completedSourceSelection>) {
  const session = (readEchoAgentSessions(services) as CompletedSession[]).find((item) => item?.id === input.sessionId);
  if (!session) throw new LearningError('not-found', 'The source conversation is unavailable.');
  if (listAgentRuns({ chatSessionId: input.sessionId, limit: 100 })
    .some((run) => ['queued', 'running', 'streaming', 'waiting_approval'].includes(run.status))) {
    throw new LearningError('conflict', 'Wait for the conversation to finish before saving its source.');
  }
  const message = session.messages[input.messageIndex] as SessionMessage;
  if (message?.role !== 'assistant' || typeof message.content !== 'string' || !message.content.trim()
    || message.content.startsWith('__error__') || sourceHash(message.content) !== input.messageHash) {
    throw new LearningError('conflict', 'The selected reply changed or is unavailable.');
  }
  const preceding = session.messages
    .slice(0, input.messageIndex)
    .reverse()
    .map((item) => item as SessionMessage)
    .find((item) => item?.role === 'user' && typeof item.content === 'string' && item.content.trim());
  return {
    session,
    text: message.content,
    question: typeof preceding?.content === 'string' ? preceding.content.trim() : null,
  };
}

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
  /** Home whose agent stores are read; the host passes `services.homeDir`. */
  homeDir?: string;
  /** Injection seam for tests; defaults to the adapter registry. */
  listSessions?: typeof listRuntimeSessionTranscripts;
};

export async function readHistorySessionsForAgreements(options: ReadHistorySessionsOptions = {}): Promise<HistorySession[]> {
  const now = options.now ?? new Date();
  const windowDays = positiveOr(options.windowDays, DEFAULT_AGREEMENT_HISTORY_DAYS);
  const maxSessionsPerProject = positiveOr(options.maxSessionsPerProject, DEFAULT_MAX_SESSIONS_PER_PROJECT);
  const listSessions = options.listSessions ?? listRuntimeSessionTranscripts;
  const updatedSince = now.getTime() - windowDays * DAY_MS;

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
        ...(options.homeDir ? { homeDir: options.homeDir } : {}),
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
