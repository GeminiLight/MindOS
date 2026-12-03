import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveSafe } from '../../foundation/security/index.js';
import {
  ECHO_CARD_SEGMENTS,
  normalizeEchoAgreementProvenance,
  normalizeEchoCardLocale,
  type EchoCard,
  type EchoCardKind,
  type EchoCardReview,
  type EchoCardSegment,
  type EchoCardSource,
  type EchoCardSourceMessageRef,
  type EchoCardSourceSession,
  type EchoCardsState,
  type EchoSegmentGenerationState,
} from './cards.js';
import {
  DEFAULT_ECHO_CARD_SCHEDULE,
  defaultEchoCardWindowMinutes,
  normalizeEchoCardSchedule,
} from './schedule.js';

/**
 * Echo card persistence: `.mindos/echo/cards.json` under the mind root, and the
 * normalizers that make every read tolerant of older or hand-edited files.
 * Split out of `card-generator.ts`, which keeps generation and review.
 */
/** Title for a stored card that lost its own; matches the generator's English copy. */
const UNTITLED_CARD = 'Untitled Echo card';

export const ECHO_CARDS_STATE_PATH = '.mindos/echo/cards.json';
export const MAX_ACTIVE_CARDS = 5;
export const MAX_STORED_CARDS = 80;
export const MAX_CONTENT_CHARS = 420;

export const SEGMENT_KIND: Record<EchoCardSegment, EchoCardKind[]> = {
  imprint: ['digest', 'moment'],
  insight: ['pattern', 'judgment'],
  promotion: ['agreement', 'playbook', 'practice'],
};

export const DEFAULT_KIND: Record<EchoCardSegment, EchoCardKind> = {
  imprint: 'moment',
  insight: 'pattern',
  promotion: 'playbook',
};

export function readEchoCardsState(mindRoot: string): EchoCardsState {
  try {
    const abs = resolveSafe(mindRoot, ECHO_CARDS_STATE_PATH);
    if (!fs.existsSync(abs)) return emptyState();
    return normalizeState(JSON.parse(fs.readFileSync(abs, 'utf-8')));
  } catch {
    return emptyState();
  }
}

/**
 * Concurrency contract for cards.json:
 * - Synchronous writers (updateEchoCard, deleteEchoCard, updateEchoCardSchedule,
 *   reviewEchoPromotionCard) read, modify and write inside one JS turn, so
 *   they cannot interleave with each other.
 * - Async generation awaits a multi-second model call. It must never write a
 *   snapshot taken before that await; completeGeneration() re-reads the file
 *   and merges only its own segment. Generations for one mindRoot are also
 *   serialized through a promise queue so two runs cannot both increment
 *   runCount from the same base.
 * - Every write is temp + rename so a crash never leaves a truncated file.
 */
export function writeEchoCardsState(mindRoot: string, state: EchoCardsState): void {
  const abs = resolveSafe(mindRoot, ECHO_CARDS_STATE_PATH);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const temp = `${abs}.${process.pid}.${Date.now().toString(36)}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(normalizeState(state), null, 2)}\n`, 'utf-8');
    fs.renameSync(temp, abs);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* best-effort cleanup */ }
    throw error;
  }
}

export function emptyState(): EchoCardsState {
  return {
    schemaVersion: 1,
    segments: Object.fromEntries(ECHO_CARD_SEGMENTS.map((segment) => [
      segment,
      emptySegmentState(),
    ])) as Record<EchoCardSegment, EchoSegmentGenerationState>,
    cards: [],
  };
}

export function emptySegmentState(): EchoSegmentGenerationState {
  const schedule = { ...DEFAULT_ECHO_CARD_SCHEDULE };
  return {
    schedule,
    runCount: 0,
    windowMinutes: defaultEchoCardWindowMinutes(schedule),
  };
}

export function normalizeState(value: unknown): EchoCardsState {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const empty = emptyState();
  const rawSegments = record.segments && typeof record.segments === 'object' && !Array.isArray(record.segments)
    ? record.segments as Record<string, unknown>
    : {};
  const segments = Object.fromEntries(ECHO_CARD_SEGMENTS.map((segment) => [
    segment,
    normalizeSegmentState(rawSegments[segment], empty.segments[segment]),
  ])) as Record<EchoCardSegment, EchoSegmentGenerationState>;
  const cards = Array.isArray(record.cards)
    ? record.cards.map(normalizeCard).filter((card): card is EchoCard => Boolean(card))
    : [];
  return {
    schemaVersion: 1,
    segments,
    cards: cards
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, MAX_STORED_CARDS),
  };
}

export function normalizeSegmentState(value: unknown, base: EchoSegmentGenerationState): EchoSegmentGenerationState {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const schedule = normalizeEchoCardSchedule(record.schedule, base.schedule);
  return {
    ...(typeof record.checkpointAt === 'string' && isValidDate(record.checkpointAt) ? { checkpointAt: record.checkpointAt } : {}),
    ...(typeof record.lastGeneratedAt === 'string' && isValidDate(record.lastGeneratedAt) ? { lastGeneratedAt: record.lastGeneratedAt } : {}),
    ...(record.lastTrigger === 'manual' || record.lastTrigger === 'auto' ? { lastTrigger: record.lastTrigger } : {}),
    ...(record.lastGenerationMode === 'lm' || record.lastGenerationMode === 'deterministic' ? { lastGenerationMode: record.lastGenerationMode } : {}),
    ...(typeof record.lastGenerationError === 'string' && record.lastGenerationError.trim() ? { lastGenerationError: normalizeText(record.lastGenerationError, 260) } : {}),
    schedule,
    runCount: typeof record.runCount === 'number' && Number.isFinite(record.runCount) ? Math.max(0, Math.floor(record.runCount)) : 0,
    windowMinutes: typeof record.windowMinutes === 'number' && Number.isFinite(record.windowMinutes)
      ? Math.max(1, Math.floor(record.windowMinutes))
      : defaultEchoCardWindowMinutes(schedule),
  };
}

export function normalizeCard(value: unknown): EchoCard | null {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const segment = typeof record.segment === 'string' && ECHO_CARD_SEGMENTS.includes(record.segment as EchoCardSegment)
    ? record.segment as EchoCardSegment
    : null;
  if (!id || !segment) return null;
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const content = normalizeText(record.content, MAX_CONTENT_CHARS);
  if (!content) return null;
  const source = normalizeCardSource(record.source);
  if (!source) return null;
  const kind = normalizeKind(record.kind, segment);
  const review = normalizeCardReview(record.review);
  return {
    id,
    segment,
    kind,
    title: normalizeText(record.title, 120) || UNTITLED_CARD,
    content,
    createdAt: normalizeCreatedAt(record.createdAt, nowDate),
    updatedAt: typeof record.updatedAt === 'string' && isValidDate(record.updatedAt) ? record.updatedAt : now,
    source,
    confidence: typeof record.confidence === 'number' && Number.isFinite(record.confidence)
      ? Math.max(0, Math.min(1, record.confidence))
      : 0.5,
    status: record.status === 'deleted' ? 'deleted' : 'active',
    generatedAt: typeof record.generatedAt === 'string' && isValidDate(record.generatedAt) ? record.generatedAt : now,
    generation: normalizeGeneration(record.generation, segment),
    ...(record.userEdited === true ? { userEdited: true } : {}),
    ...(review ? { review } : {}),
  };
}

export function normalizeCardReview(value: unknown): EchoCardReview | null {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  if (record.status !== 'pending' && record.status !== 'approved' && record.status !== 'rejected') return null;
  const reviewedAt = typeof record.reviewedAt === 'string' && isValidDate(record.reviewedAt)
    ? record.reviewedAt
    : undefined;
  const note = normalizeText(record.note, 1_000);
  const assetId = normalizeText(record.assetId, 120);
  const targetPath = normalizeText(record.targetPath, 1_000);
  return {
    status: record.status,
    ...(reviewedAt ? { reviewedAt } : {}),
    ...(note ? { note } : {}),
    ...(assetId ? { assetId } : {}),
    ...(targetPath ? { targetPath } : {}),
  };
}

export function normalizeKind(value: unknown, segment: EchoCardSegment): EchoCardKind {
  return typeof value === 'string' && SEGMENT_KIND[segment].includes(value as EchoCardKind)
    ? value as EchoCardKind
    : DEFAULT_KIND[segment];
}

export function normalizeGeneration(value: unknown, segment: EchoCardSegment): EchoCard['generation'] {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  return {
    method: record.method === 'lm' || record.method === 'deterministic' ? record.method : 'deterministic',
    trigger: record.trigger === 'manual' || record.trigger === 'auto' ? record.trigger : 'auto',
    locale: normalizeEchoCardLocale(record.locale),
    ...(typeof record.taskId === 'string' && record.taskId.trim() ? { taskId: normalizeText(record.taskId, 80) } : {}),
    ...(typeof record.promptVersion === 'string' && record.promptVersion.trim() ? { promptVersion: normalizeText(record.promptVersion, 80) } : {}),
  };
}

export function normalizeCreatedAt(value: unknown, fallback: Date): string {
  if (typeof value !== 'string') return fallback.toISOString();
  const trimmed = normalizeText(value, 32);
  if (!trimmed) return fallback.toISOString();
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return fallback.toISOString();
  return parsed.toISOString();
}

export function normalizeCardSource(value: unknown): EchoCardSource | null {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const label = normalizeText(record.label, 220);
  const sessions = normalizeCardSourceSessions(record.sessions);
  const agreement = normalizeEchoAgreementProvenance(record.agreement);
  return sessions.length > 0
    ? {
      label,
      sessions,
      ...(agreement ? { agreement } : {}),
    }
    : null;
}

export function normalizeCardSourceSessions(value: unknown): EchoCardSourceSession[] {
  if (!Array.isArray(value)) return [];
  const sessions = value
    .map((item) => {
      const record = item && typeof item === 'object' && !Array.isArray(item)
        ? item as Record<string, unknown>
        : {};
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      if (!id) return null;
      const title = normalizeText(record.title, 120);
      const runtime = normalizeText(record.runtime, 80);
      const createdAt = typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
        ? record.createdAt
        : undefined;
      const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
        ? record.updatedAt
        : undefined;
      const messageRefs = normalizeSourceMessageRefs(record.messageRefs);
      return {
        id,
        ...(title ? { title } : {}),
        ...(runtime ? { runtime } : {}),
        ...(createdAt !== undefined ? { createdAt } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
        ...(messageRefs.length > 0 ? { messageRefs } : {}),
      };
    })
    .filter((item): item is EchoCardSourceSession => item !== null);

  const byId = new Map<string, EchoCardSourceSession>();
  for (const session of sessions) {
    const previous = byId.get(session.id);
    if (!previous) {
      byId.set(session.id, session);
      continue;
    }
    byId.set(session.id, {
      ...previous,
      ...session,
      messageRefs: uniqueMessageRefs([
        ...(previous.messageRefs ?? []),
        ...(session.messageRefs ?? []),
      ]),
    });
  }
  return [...byId.values()];
}

export function normalizeSourceMessageRefs(value: unknown): EchoCardSourceMessageRef[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = item && typeof item === 'object' && !Array.isArray(item)
        ? item as Record<string, unknown>
        : {};
      const role = typeof record.role === 'string' ? record.role.trim() : '';
      const quote = normalizeText(record.quote, 600);
      const messageIndex = typeof record.messageIndex === 'number' && Number.isFinite(record.messageIndex)
        ? Math.max(0, Math.floor(record.messageIndex))
        : -1;
      if (!role || !quote || messageIndex < 0) return null;
      return { messageIndex, role, quote };
    })
    .filter((item): item is EchoCardSourceMessageRef => item !== null);
}

export function objectField(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function normalizeText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}...`;
}

export function stableHash(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function isValidDate(value: string): boolean {
  return Number.isFinite(Date.parse(value));
}

export function uniqueMessageRefs(refs: EchoCardSourceMessageRef[]): EchoCardSourceMessageRef[] {
  const seen = new Set<string>();
  const result: EchoCardSourceMessageRef[] = [];
  for (const ref of refs) {
    const key = `${ref.messageIndex}:${ref.role}:${ref.quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ref);
  }
  return result;
}
