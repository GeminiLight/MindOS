import {
  activeCards,
  activeEchoCards,
  deleteEchoCard,
  deleteImprintCard,
  generateEchoCardsWithAi,
  generateImprintsWithAi,
  getEchoCardScheduleStatus,
  getImprintScheduleStatus,
  listEchoItems,
  normalizeEchoCardLocale,
  normalizeEchoCardSegment,
  normalizeEchoStoredSegment,
  normalizeImprintLocale,
  readEchoCardsState,
  readEchoItemDetail,
  readImprintGenerationState,
  reviewEchoPromotionCard,
  saveEchoDraft,
  saveEchoItem,
  updateEchoCard,
  updateEchoCardSchedule,
  updateImprintCard,
  updateImprintSchedule,
  type EchoCardSegment,
  type EchoCardsState,
  type EchoGenerationTrigger,
  type EchoOutputLocale,
  type ImprintGenerationState,
} from '../../knowledge/echo/index.js';
import { json, type MindosServerResponse } from '../response.js';
import type { MindosRouteContext } from '../route-table.js';
import { appendContentChangeToLog } from './change-log-store.js';
import { readCookie } from './echo-http.js';
import { echoAiTaskRunner } from './echo-host.js';
import { readEchoAgentSessions, readHistorySessionsForAgreements } from './echo-sources.js';

/**
 * `/api/echo` (saved notes and drafts), `/api/echo/cards` and
 * `/api/echo/imprints`. Unexpected errors are thrown so each host maps them
 * with its own error policy, as the Web routes did with `handleRouteErrorSimple`.
 */

type Ctx = Pick<MindosRouteContext, 'request' | 'query' | 'headers' | 'services' | 'signal'>;

const error = (message: string, status: number) => json({ error: message }, { status });

/** `await req.json()`; `undefined` when the body is not JSON. */
async function jsonOrUndefined(request: Request): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = await request.json();
    return (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export function handleEchoGet({ query, services }: Ctx): MindosServerResponse {
  const segment = normalizeEchoStoredSegment(query.get('segment'));
  if (query.has('segment') && !segment) return error('invalid segment', 400);
  const itemPath = query.get('path');
  if (itemPath != null) {
    if (!segment) return error('segment is required', 400);
    const item = readEchoItemDetail(services.mindRoot, segment, itemPath);
    if (!item) return error('Echo item not found', 404);
    return json({ item });
  }
  return json(listEchoItems(services.mindRoot, segment ?? undefined));
}

export async function handleEchoPost({ request, services }: Ctx): Promise<MindosServerResponse> {
  const body = await jsonOrUndefined(request);
  if (!body) return error('invalid JSON', 400);
  const op = typeof body.op === 'string' ? body.op : '';
  const segment = normalizeEchoStoredSegment(body.segment);
  const markdown = typeof body.markdown === 'string' ? body.markdown.trim() : '';
  const assistantId = typeof body.assistantId === 'string' && body.assistantId.trim() ? body.assistantId.trim() : undefined;
  const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined;
  if (!segment) return error('invalid segment', 400);
  if (!markdown) return error('missing markdown', 400);

  if (op === 'draft') {
    return json({ ok: true, draft: saveEchoDraft(services.mindRoot, { segment, markdown, assistantId, title }) });
  }
  if (op === 'save') {
    const result = saveEchoItem(services.mindRoot, { segment, markdown, assistantId, title });
    try {
      appendContentChangeToLog(services.mindRoot, {
        op: 'create_file',
        path: result.item.path,
        source: 'user',
        summary: `Saved Echo ${segment} note`,
        after: result.content,
      });
    } catch (logError) {
      console.warn('[echo.route] failed to append content change log:', (logError as Error).message);
    }
    services.knowledgeWrites?.onChanged?.({ treeChanged: true, paths: [result.item.path] });
    return json({ ok: true, item: result.item });
  }
  return error('unknown op', 400);
}

const normalizeTrigger = (value: unknown): EchoGenerationTrigger => (value === 'manual' ? 'manual' : 'auto');

/** Explicit body locale, then the `locale` cookie, then `Accept-Language`. */
function requestLocale(value: unknown, headers: Headers, normalize: (value: unknown) => EchoOutputLocale): EchoOutputLocale {
  const explicit = normalize(value);
  if (explicit === 'zh' || value === 'en') return explicit;
  const cookie = readCookie(headers, 'locale');
  if (cookie === 'zh' || cookie === 'en') return cookie;
  return (headers.get('accept-language') ?? '').toLowerCase().includes('zh') ? 'zh' : 'en';
}

function summarizeSegmentState(state: EchoCardsState, segment: EchoCardSegment, now = new Date()) {
  const segmentState = state.segments[segment];
  return {
    schemaVersion: state.schemaVersion,
    segment,
    checkpointAt: segmentState.checkpointAt,
    lastGeneratedAt: segmentState.lastGeneratedAt,
    lastTrigger: segmentState.lastTrigger,
    lastGenerationMode: segmentState.lastGenerationMode,
    lastGenerationError: segmentState.lastGenerationError,
    runCount: segmentState.runCount,
    windowMinutes: segmentState.windowMinutes,
    activeCount: activeEchoCards(state, segment).length,
    schedule: getEchoCardScheduleStatus(segmentState, now),
  };
}

function cardsView(state: EchoCardsState, segment: EchoCardSegment) {
  return { state: summarizeSegmentState(state, segment), cards: activeEchoCards(state, segment) };
}

export function handleEchoCardsGet({ query, services }: Ctx): MindosServerResponse {
  const segment = normalizeEchoCardSegment(query.get('segment'));
  if (!segment) return error('segment is required', 400);
  return json(cardsView(readEchoCardsState(services.mindRoot), segment));
}

export async function handleEchoCardsPost({ request, headers, services, signal }: Ctx): Promise<MindosServerResponse> {
  const body = (await jsonOrUndefined(request)) ?? {};
  const segment = normalizeEchoCardSegment(body.segment);
  if (!segment) return error('segment is required', 400);
  const trigger = normalizeTrigger(body.trigger);
  const locale = requestLocale(body.locale, headers, normalizeEchoCardLocale);
  const mindRoot = services.mindRoot;
  const now = new Date();
  const currentState = readEchoCardsState(mindRoot);
  if (trigger === 'auto' && !getEchoCardScheduleStatus(currentState.segments[segment], now).due) {
    return json({ state: summarizeSegmentState(currentState, segment, now), cards: activeEchoCards(currentState, segment), skipped: true });
  }
  const sessions = readEchoAgentSessions(services);
  const result = await generateEchoCardsWithAi({
    mindRoot,
    segment,
    sessions,
    // Standing rules are usually said outside MindOS, in a terminal session it
    // never saw. Only the promotion segment has agreements, so only it pays
    // for reading agent history from disk.
    ...(segment === 'promotion'
      ? { agreementSessions: [...sessions, ...(await readHistorySessionsForAgreements({ now, homeDir: services.homeDir }))] }
      : {}),
    trigger,
    locale,
    now,
    aiTaskRunner: echoAiTaskRunner(services),
    signal,
  });
  return json({
    state: summarizeSegmentState(result.state, segment),
    cards: result.cards,
    sourceWindow: result.sourceWindow,
    extraction: result.extraction,
  });
}

export async function handleEchoCardsPatch({ request, services }: Ctx): Promise<MindosServerResponse> {
  const body = await jsonOrUndefined(request);
  if (!body) return error('invalid JSON', 400);
  const segment = normalizeEchoCardSegment(body.segment);
  if (!segment) return error('segment is required', 400);
  if ('schedule' in body) {
    return json({ ok: true, ...cardsView(updateEchoCardSchedule(services.mindRoot, segment, body.schedule), segment) });
  }
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return error('id is required', 400);
  if (body.action === 'approve' || body.action === 'reject') {
    if (segment !== 'promotion') return error('Only promotion cards can be reviewed', 400);
    const reviewed = reviewEchoPromotionCard(services.mindRoot, id, body.action, body.note);
    if (!reviewed) return error('Echo card not found', 404);
    return json({ ok: true, ...reviewed, ...cardsView(readEchoCardsState(services.mindRoot), segment) });
  }
  if (typeof body.title !== 'string' && typeof body.content !== 'string') return error('title or content is required', 400);
  const card = updateEchoCard(services.mindRoot, segment, id, { title: body.title, content: body.content });
  if (!card) return error('Echo card not found', 404);
  return json({ ok: true, card, ...cardsView(readEchoCardsState(services.mindRoot), segment) });
}

export async function handleEchoCardsDelete({ request, services }: Ctx): Promise<MindosServerResponse> {
  const body = await jsonOrUndefined(request);
  if (!body) return error('invalid JSON', 400);
  const segment = normalizeEchoCardSegment(body.segment);
  if (!segment) return error('segment is required', 400);
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return error('id is required', 400);
  if (!deleteEchoCard(services.mindRoot, segment, id)) return error('Echo card not found', 404);
  return json({ ok: true, ...cardsView(readEchoCardsState(services.mindRoot), segment) });
}

function summarizeImprintState(state: ImprintGenerationState, now = new Date()) {
  return {
    schemaVersion: state.schemaVersion,
    checkpointAt: state.checkpointAt,
    lastGeneratedAt: state.lastGeneratedAt,
    lastTrigger: state.lastTrigger,
    lastGenerationMode: state.lastGenerationMode,
    lastGenerationError: state.lastGenerationError,
    runCount: state.runCount,
    windowMinutes: state.windowMinutes,
    activeCount: activeCards(state).length,
    schedule: getImprintScheduleStatus(state, now),
  };
}

function imprintsView(state: ImprintGenerationState) {
  return { state: summarizeImprintState(state), cards: activeCards(state) };
}

export function handleEchoImprintsGet({ services }: Ctx): MindosServerResponse {
  return json(imprintsView(readImprintGenerationState(services.mindRoot)));
}

export async function handleEchoImprintsPost({ request, headers, services, signal }: Ctx): Promise<MindosServerResponse> {
  const body = (await jsonOrUndefined(request)) ?? {};
  const trigger = normalizeTrigger(body.trigger);
  const locale = requestLocale(body.locale, headers, normalizeImprintLocale);
  const now = new Date();
  const currentState = readImprintGenerationState(services.mindRoot);
  if (trigger === 'auto' && !getImprintScheduleStatus(currentState, now).due) {
    return json({ state: summarizeImprintState(currentState, now), cards: activeCards(currentState), skipped: true });
  }
  const result = await generateImprintsWithAi({
    mindRoot: services.mindRoot,
    sessions: readEchoAgentSessions(services),
    trigger,
    locale,
    now,
    aiTaskRunner: echoAiTaskRunner(services),
    signal,
  });
  return json({
    state: summarizeImprintState(result.state),
    cards: result.cards,
    sourceWindow: result.sourceWindow,
    extraction: result.extraction,
  });
}

export async function handleEchoImprintsPatch({ request, services }: Ctx): Promise<MindosServerResponse> {
  const body = await jsonOrUndefined(request);
  if (!body) return error('invalid JSON', 400);
  if ('schedule' in body) return json({ ok: true, ...imprintsView(updateImprintSchedule(services.mindRoot, body.schedule)) });
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return error('id is required', 400);
  if (typeof body.title !== 'string' && typeof body.content !== 'string') return error('title or content is required', 400);
  const card = updateImprintCard(services.mindRoot, id, { title: body.title, content: body.content });
  if (!card) return error('Imprint card not found', 404);
  return json({ ok: true, card, ...imprintsView(readImprintGenerationState(services.mindRoot)) });
}

export async function handleEchoImprintsDelete({ request, services }: Ctx): Promise<MindosServerResponse> {
  const body = await jsonOrUndefined(request);
  if (!body) return error('invalid JSON', 400);
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return error('id is required', 400);
  if (!deleteImprintCard(services.mindRoot, id)) return error('Imprint card not found', 404);
  return json({ ok: true, ...imprintsView(readImprintGenerationState(services.mindRoot)) });
}
