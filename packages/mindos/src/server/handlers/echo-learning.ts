import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  assessMethodCheck,
  assessMethodComparison,
  beginMethodComparisonRun,
  captureMethodCheck,
  createMethodCheck,
  createMethodComparison,
  createMethodHandoff,
  finishMethodComparisonRun,
  getLearningLoop,
  getMethodCheck,
  getMethodComparison,
  getTransferMethods,
  getTransferPractice,
  inspectTransferHelp,
  LearningError,
  learningAgentEvidence,
  learningMarkdown,
  listLearningLoops,
  listMethodChecks,
  listMethodComparisons,
  listTransferPractices,
  prepareLearningMethodTrial,
  prepareMethodCheck,
  prepareTransferHelp,
  previewMethodHandoff,
  startLearningCorrection,
  startLearningLoop,
  startTransferPractice,
  transferPracticeId,
  updateLearningLoop,
  updateTransferPractice,
} from '../../knowledge.js';
import { readEchoCardsState } from '../../knowledge/echo/index.js';
import type { MindosServerResponse } from '../response.js';
import type { MindosRouteContext } from '../route-table.js';
import type { MindosHttpServices } from '../services.js';
import { handleAgentRuntimesGet } from './agent-runtimes.js';
import { type EchoAgentRuntimeDescriptor, learningFailure, learningStatus, NO_STORE, noStore, readObjectBody } from './echo-http.js';
import { echoStudyModel } from './echo-host.js';
import { readCompletedReply } from './echo-sources.js';

/**
 * The Echo learning loop: corrections, learning records, transfer practice,
 * method checks and method comparisons. Every route answers `{ code }` with
 * the learning status map; learning records also carry `error`.
 */

type Ctx = Pick<MindosRouteContext, 'request' | 'url' | 'query' | 'headers' | 'services' | 'signal'>;

const attachment = (body: string, filename: string, contentType = 'application/json'): MindosServerResponse<Uint8Array> => ({
  status: 200,
  body: new TextEncoder().encode(body),
  headers: { 'Content-Type': contentType, ...NO_STORE, 'Content-Disposition': `attachment; filename="${filename}"` },
});

// ── /api/echo/corrections ────────────────────────────────────────────────

const correctionField = z.string().trim().min(1).max(1600);
const correctionSchema = z.object({
  sessionId: z.string().min(1).max(200),
  messageIndex: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  messageHash: z.string().regex(/^[a-f0-9]{64}$/),
  behavior: correctionField,
  scope: correctionField,
  check: correctionField,
});

export async function handleEchoCorrectionsPost({ request, services }: Ctx): Promise<MindosServerResponse> {
  try {
    const raw = await request.text();
    if (raw.length > 16_000) return noStore({ code: 'invalid' }, 400);
    let input: z.infer<typeof correctionSchema>;
    try { input = correctionSchema.parse(JSON.parse(raw)); } catch { return noStore({ code: 'invalid' }, 400); }
    const { session, text: reply } = readCompletedReply(services, input);
    const identity = createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 24);
    const loop = startLearningCorrection(services.mindRoot, {
      cardId: 'correction-' + identity,
      title: input.behavior.slice(0, 100),
      content: input.behavior,
      sessions: [{
        id: session.id,
        title: typeof session.title === 'string' ? session.title.slice(0, 200) : undefined,
        messageRefs: [{ messageIndex: input.messageIndex, role: 'assistant', quote: reply.slice(0, 1000) }],
      }],
    }, { behavior: input.behavior, scope: input.scope, check: input.check });
    return noStore({ loop });
  } catch (error) {
    return learningFailure(error);
  }
}

// ── /api/echo/learning ───────────────────────────────────────────────────

function learningRecordFailure(error: unknown): MindosServerResponse {
  if (error instanceof LearningError) return noStore({ error: error.message, code: error.code }, learningStatus(error.code));
  return noStore({ error: 'Learning records are unavailable. Please try again.', code: 'storage' }, 500);
}

const readLearningBody = (request: Request) => readObjectBody(request, 64_000, 'Invalid request body.');

export function handleEchoLearningGet({ query, services }: Ctx): MindosServerResponse {
  try {
    const root = services.mindRoot;
    const id = query.get('id');
    if (!id) return noStore({ loops: listLearningLoops(root) });
    const loop = getLearningLoop(root, id);
    if (!loop) throw new LearningError('not-found', 'Learning record not found.');
    if (query.get('action') === 'trial') {
      const index = query.get('attemptIndex');
      const revision = query.get('revisionIndex') ?? '0';
      if (!/^\d+$/.test(revision)) throw new LearningError('invalid', 'Choose a valid method version.');
      const version = query.get('version');
      if (index === null || version === null || !/^-?\d+$/.test(index) || !/^\d+$/.test(version)) throw new LearningError('invalid', 'Choose a method version.');
      return noStore({ trial: prepareLearningMethodTrial(root, id, Number(index), Number(version), Number(revision)) });
    }
    if (query.get('format') === 'markdown') {
      return attachment(learningMarkdown(loop, query.get('locale') === 'zh' ? 'zh' : 'en'), `${loop.id}.md`, 'text/markdown; charset=utf-8');
    }
    return noStore({ loop, agentEvidence: learningAgentEvidence(root, loop) });
  } catch (error) {
    return learningRecordFailure(error);
  }
}

export async function handleEchoLearningPost({ request, services }: Ctx): Promise<MindosServerResponse> {
  try {
    const body = await readLearningBody(request);
    if (typeof body.cardId !== 'string' || !body.cardId.trim() || body.cardId.length > 120) {
      throw new LearningError('invalid', 'Choose an insight first.');
    }
    const root = services.mindRoot;
    // The client supplies only an id; evidence and text always come from the persisted card.
    const card = readEchoCardsState(root).cards.find((item) => item.id === body.cardId && item.segment === 'insight' && item.status === 'active');
    if (!card) throw new LearningError('not-found', 'This insight is no longer available.');
    return noStore({
      loop: startLearningLoop(root, {
        cardId: card.id,
        title: card.title,
        content: card.content,
        sessions: card.source.sessions.filter((session) => session.messageRefs?.length),
      }),
    });
  } catch (error) {
    return learningRecordFailure(error);
  }
}

export async function handleEchoLearningPatch({ request, services }: Ctx): Promise<MindosServerResponse> {
  try {
    const { id, ...command } = await readLearningBody(request);
    if (typeof id !== 'string') throw new LearningError('invalid', 'A learning record id is required.');
    try {
      return noStore({ loop: updateLearningLoop(services.mindRoot, id, command) });
    } finally {
      // Publication may succeed before the journal write fails; refresh in either case.
      if (['approve-agent', 'pause-agent', 'resume-agent'].includes(String(command.action))) {
        services.knowledgeWrites?.onChanged?.({ treeChanged: true, paths: [] });
      }
    }
  } catch (error) {
    return learningRecordFailure(error);
  }
}

// ── /api/echo/transfer ───────────────────────────────────────────────────

const readTransferBody = (request: Request) => readObjectBody(request, 16_000, 'Invalid request body.');

export function handleEchoTransferGet({ query, services }: Ctx): MindosServerResponse {
  try {
    const root = services.mindRoot;
    if (query.get('list') === 'pending') return noStore(listTransferPractices(root));
    const learningId = query.get('learningId');
    const practice = getTransferPractice(root, query.get('id') ?? transferPracticeId(learningId ?? ''));
    if (query.get('format') === 'json' && practice) return attachment(JSON.stringify(practice, null, 2), `${practice.id}.json`);
    return noStore({ practice, methods: !practice && learningId ? getTransferMethods(root, learningId) : [] });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoTransferPost({ request, services }: Ctx): Promise<MindosServerResponse> {
  try {
    const input = await readTransferBody(request);
    if (typeof input.learningId !== 'string') throw new LearningError('invalid', 'Choose a learning record.');
    return noStore({ practice: startTransferPractice(services.mindRoot, input.learningId, input.locale === 'zh' ? 'zh' : 'en', new Date(), input.methodMatch) });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoTransferPatch({ request, services }: Ctx): Promise<MindosServerResponse> {
  try {
    const input = await readTransferBody(request);
    if (typeof input.id !== 'string') throw new LearningError('invalid', 'Choose a practice.');
    if (input.action === 'prepare-help') return noStore(prepareTransferHelp(services.mindRoot, input.id, input));
    if (input.action === 'inspect-help') return noStore({ practice: inspectTransferHelp(services.mindRoot, input.id, input) });
    return noStore({ practice: updateTransferPractice(services.mindRoot, input.id, input) });
  } catch (error) {
    return learningFailure(error);
  }
}

// ── /api/echo/method-checks ──────────────────────────────────────────────

async function listAgentRuntimes(services: MindosHttpServices): Promise<EchoAgentRuntimeDescriptor[] | undefined> {
  const injected = services.echo?.listAgentRuntimes;
  if (injected) return injected();
  const response = await handleAgentRuntimesGet(new URLSearchParams(), {
    readSettings: services.readSettings,
    events: services.events,
    ...(services.agentRuntimes ?? {}),
  });
  if (response.status < 200 || response.status >= 300) throw new LearningError('storage', 'Could not check available Agents.');
  return (response.body as { runtimes?: EchoAgentRuntimeDescriptor[] } | undefined)?.runtimes;
}

/** The receiving Agent must be one the runtime picker currently reports as available. */
async function availableTarget(services: MindosHttpServices, target: unknown) {
  if (!target || typeof target !== 'object') throw new LearningError('invalid', 'Choose a receiving Agent.');
  const requested = target as { id?: unknown; kind?: unknown };
  const runtimes = await listAgentRuntimes(services);
  const selected = runtimes?.find((item) => item.id === requested.id && item.kind === requested.kind);
  if (!selected || selected.status !== 'available') throw new LearningError('conflict', 'This Agent is unavailable. Refresh the choices.');
  return { id: selected.id, kind: selected.kind, name: selected.name };
}

const readMethodCheckBody = (request: Request) => readObjectBody(request, 16_000, 'Invalid request');

export function handleEchoMethodChecksGet({ query, services }: Ctx): MindosServerResponse {
  try {
    const root = services.mindRoot;
    const id = query.get('id');
    if (id) {
      if (query.get('preview') === 'handoff') return noStore(previewMethodHandoff(root, id));
      const view = getMethodCheck(root, id);
      if (!view) throw new LearningError('not-found', 'Check not found');
      if (query.get('format') === 'json') return attachment(JSON.stringify(view.check, null, 2), `${view.check.id}.json`);
      return noStore(view);
    }
    const result = listMethodChecks(
      root,
      query.get('learningId') ?? '',
      Number(query.get('attemptIndex') ?? -1),
      Number(query.get('revisionIndex') ?? 0),
    );
    return noStore({
      checks: result.checks.map((check) => ({ id: check.id, createdAt: check.createdAt, version: check.version })),
      unavailableCount: result.unavailableCount,
    });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoMethodChecksPost({ request, services }: Ctx): Promise<MindosServerResponse> {
  try {
    return noStore({ check: createMethodCheck(services.mindRoot, await readMethodCheckBody(request)), runs: [] });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoMethodChecksPatch({ request, services }: Ctx): Promise<MindosServerResponse> {
  try {
    const input = await readMethodCheckBody(request);
    if (typeof input.id !== 'string') throw new LearningError('invalid', 'Choose a check');
    const root = services.mindRoot;
    if (input.action === 'prepare') {
      if (input.handoffId) {
        const handoff = getMethodCheck(root, input.id)?.check.handoffs?.find((item) => item.id === input.handoffId);
        if (!handoff) throw new LearningError('not-found', 'Handoff not found.');
        await availableTarget(services, handoff.target);
      }
      return noStore(prepareMethodCheck(root, input.id, input));
    }
    if (input.action === 'handoff') {
      const target = await availableTarget(services, input.target);
      const check = createMethodHandoff(root, input.id, { ...input, target });
      return noStore({ ...getMethodCheck(root, check.id), check });
    }
    const check = input.action === 'capture'
      ? captureMethodCheck(root, input.id, input)
      : input.action === 'assess' ? assessMethodCheck(root, input.id, input) : null;
    if (!check) throw new LearningError('invalid', 'Choose an action');
    return noStore({ ...getMethodCheck(root, check.id), check });
  } catch (error) {
    return learningFailure(error);
  }
}

// ── /api/echo/method-comparisons ─────────────────────────────────────────

const readComparisonBody = (request: Request) => readObjectBody(request, 26_000, 'Invalid comparison request.');

export function handleEchoMethodComparisonsGet({ query, services }: Ctx): MindosServerResponse {
  try {
    const root = services.mindRoot;
    const id = query.get('id');
    if (id) {
      const comparison = getMethodComparison(root, id);
      if (!comparison) throw new LearningError('not-found', 'Comparison not found.');
      if (query.get('format') === 'json') return attachment(JSON.stringify(comparison, null, 2), `${comparison.id}.json`);
      return noStore({ comparison });
    }
    const result = listMethodComparisons(root, query.get('learningId') ?? '', Number(query.get('attemptIndex')));
    return noStore({
      comparisons: result.comparisons.map((comparison) => ({ id: comparison.id, createdAt: comparison.createdAt, revisions: comparison.methods.map((method) => method.revisionIndex) })),
      unavailableCount: result.unavailableCount,
      runtime: echoStudyModel(services).currentComparisonRuntime(),
    });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoMethodComparisonsPost({ request, services }: Ctx): Promise<MindosServerResponse> {
  try {
    const input = await readComparisonBody(request);
    const current = echoStudyModel(services).currentComparisonRuntime();
    const requested = input.runtime as Record<string, unknown> | undefined;
    if (!current || !requested || Object.entries(current).some(([key, value]) => JSON.stringify(requested[key]) !== JSON.stringify(value))) {
      throw new LearningError('conflict', 'The model configuration changed or is unavailable.');
    }
    return noStore({ comparison: createMethodComparison(services.mindRoot, { ...input, runtime: current }) });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoMethodComparisonsPatch({ request, services, signal }: Ctx): Promise<MindosServerResponse> {
  try {
    const input = await readComparisonBody(request);
    if (typeof input.id !== 'string') throw new LearningError('invalid', 'Choose a comparison.');
    const root = services.mindRoot;
    if (input.action === 'assess') return noStore({ comparison: assessMethodComparison(root, input.id, input) });
    if (input.action !== 'run') throw new LearningError('invalid', 'Choose an action.');
    const reserved = beginMethodComparisonRun(root, input.id, input);
    if (!reserved.execute || !reserved.request) return noStore({ comparison: reserved.record });
    // Every invocation is a fresh stateless request. The shared executor rechecks frozen configuration.
    const result = await echoStudyModel(services).executeMethodComparison(reserved.request, signal);
    return noStore({ comparison: finishMethodComparisonRun(root, input.id, reserved.runId, result) });
  } catch (error) {
    return learningFailure(error);
  }
}
