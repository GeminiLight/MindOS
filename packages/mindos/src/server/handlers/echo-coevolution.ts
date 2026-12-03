import { z } from 'zod';
import { resolveCoevolutionDecisionBridge, type CoevolutionDecisionDelivery } from '../../agent/tool/coevolution-decision-bridge.js';
import {
  coevolutionCommandSchema,
  coevolutionMethods,
  coevolutionRuns,
  createCoevolutionInquiry,
  createCoevolutionTask,
  createCoevolutionTaskSchema,
  createInquiry,
  getCoevolutionTask,
  getInquiry,
  getLearningLoop,
  inquiryMethodOptions,
  inquiryRuns,
  LearningError,
  listCoevolutionTasks,
  listInquiries,
  prepareCoevolutionTaskRun,
  prepareInquiry,
  sessionExcerpts,
  updateCoevolutionTask,
  updateInquiry,
  type CoevolutionTask,
} from '../../knowledge.js';
import { listBranchStories } from '../../knowledge/branch-replay/store.js';
import type { MindosServerResponse } from '../response.js';
import type { MindosRouteContext } from '../route-table.js';
import type { MindosHttpServices } from '../services.js';
import { learningFailure, learningStatus, noStore, ownerBoundary, readStudyBody } from './echo-http.js';
import { completedSourceSelection, readCompletedReply, sourceHash } from './echo-sources.js';

/**
 * Owner-only collaboration surfaces: `/api/echo/coevolution` (tasks built
 * from a verified reply or a saved replay, with the human-decision bridge to a
 * waiting Agent) and `/api/echo/inquiries` (questions answered by methods).
 */

type Ctx = Pick<MindosRouteContext, 'request' | 'url' | 'query' | 'headers' | 'services'>;

const createTask = createCoevolutionTaskSchema
  .omit({ source: true })
  .extend({
    source: completedSourceSelection.strict().optional(),
    storyId: z.string().regex(/^replay-[\w-]{1,180}$/).optional(),
  })
  .strict()
  .refine((input) => !(input.source && input.storyId));

function coevolutionFailure(error: unknown): MindosServerResponse {
  const code = error instanceof LearningError ? error.code : 'storage';
  return noStore({
    code,
    error: error instanceof LearningError ? error.message : 'The local collaboration record is unavailable. Please retry.',
  }, learningStatus(code));
}

function taskView(root: string, task: CoevolutionTask) {
  const ids = [...new Set([...task.corrections.map((item) => item.learningId), ...task.agreements.map((item) => item.learningId)]
    .filter((id): id is string => !!id))];
  const learningLoops = ids.map((id) => getLearningLoop(root, id)).filter((loop): loop is NonNullable<typeof loop> => !!loop);
  return {
    task,
    methods: coevolutionMethods(root, `${task.title} ${task.goal}`),
    runs: coevolutionRuns(root, task),
    learningLoops,
    ...(task.inquiryId ? { inquiry: getInquiry(root, task.inquiryId) } : {}),
  };
}

export function handleEchoCoevolutionGet(ctx: Ctx): MindosServerResponse {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const { query, services } = ctx;
    if ([...query.keys()].some((key) => key !== 'id')) throw new LearningError('invalid', 'Choose a task.');
    const root = services.mindRoot;
    const id = query.get('id');
    if (id) {
      const task = getCoevolutionTask(root, id);
      if (!task) throw new LearningError('not-found', 'Collaboration task not found.');
      return noStore(taskView(root, task));
    }
    const listed = listCoevolutionTasks(root);
    return noStore({
      ...listed,
      tasks: listed.tasks.filter((task) => !task.archived),
      methods: coevolutionMethods(root),
      inquiries: listInquiries(root).inquiries,
    });
  } catch (error) {
    return coevolutionFailure(error);
  }
}

function replaySource(services: MindosHttpServices, storyId: string): CoevolutionTask['source'] {
  const story = listBranchStories(services.homeDir).find((item) => item.id === storyId);
  if (!story || !['claude', 'codex'].includes(story.source.runtime)) throw new LearningError('not-found', 'This real session replay is unavailable.');
  const messages = story.source.messages;
  const firstAssistant = () => messages.findIndex((message) => message.role === 'assistant');
  const preferred = story.scenes?.[0]?.choices[0]?.proposal.messageId;
  const messageIndex = preferred ? messages.findIndex((message) => message.id === preferred && message.role === 'assistant') : firstAssistant();
  const index = messageIndex < 0 ? firstAssistant() : messageIndex;
  const message = messages[index];
  if (!message?.text.trim()) throw new LearningError('invalid', 'This replay has no attributable Agent reply.');
  const question = messages.slice(0, index).reverse().find((item) => item.role === 'user')?.text.trim();
  return {
    kind: 'replay',
    storyId: story.id,
    runtime: story.source.runtime as 'claude' | 'codex',
    sessionId: story.source.id,
    messageIndex: index,
    messageHash: sourceHash(message.text),
    title: story.source.title.slice(0, 300),
    quote: message.text.trim().slice(0, 4000),
    excerpts: sessionExcerpts(messages),
    ...(question ? { question: question.slice(0, 4000) } : {}),
  };
}

export async function handleEchoCoevolutionPost(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const { request, services } = ctx;
    const parsed = createTask.safeParse(await readStudyBody(request));
    if (!parsed.success) throw new LearningError('invalid', 'Give this task a title and goal; choose one verified source or start your own task.');
    const { source: selection, storyId, ...input } = parsed.data;
    let source: CoevolutionTask['source'];
    if (storyId) {
      source = replaySource(services, storyId);
    } else if (selection) {
      const completed = readCompletedReply(services, selection);
      source = {
        kind: 'session',
        ...selection,
        title: (typeof completed.session.title === 'string' ? completed.session.title : input.title).slice(0, 300),
        quote: completed.text.trim().slice(0, 4000),
        ...(completed.question ? { question: completed.question.slice(0, 4000) } : {}),
      };
    }
    const root = services.mindRoot;
    return noStore(taskView(root, createCoevolutionTask(root, { ...input, ...(source ? { source } : {}) })));
  } catch (error) {
    return coevolutionFailure(error);
  }
}

export async function handleEchoCoevolutionPatch(ctx: Ctx): Promise<MindosServerResponse> {
  let action: unknown;
  const { services } = ctx;
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const root = services.mindRoot;
    const { id, ...command } = await readStudyBody(ctx.request);
    action = command.action;
    if (typeof id !== 'string') throw new LearningError('invalid', 'Choose a saved collaboration task.');
    if (action === 'prepare') {
      const input = { ...command };
      delete input.action;
      const prepared = prepareCoevolutionTaskRun(root, id, input);
      return noStore({ ...taskView(root, prepared.task), draft: prepared.draft });
    }
    if (action === 'create-inquiry') {
      const input = { ...command };
      delete input.action;
      const created = createCoevolutionInquiry(root, id, input);
      return noStore({ ...taskView(root, created.task), inquiry: created.inquiry });
    }
    let task: CoevolutionTask;
    try {
      task = updateCoevolutionTask(root, id, command);
    } catch (error) {
      const parsed = coevolutionCommandSchema.safeParse(command);
      if (!(error instanceof LearningError) || error.code !== 'conflict' || !parsed.success || parsed.data.action !== 'choose-decision') throw error;
      const choiceCommand = parsed.data;
      const current = getCoevolutionTask(root, id);
      const choice = current?.decisions.find((decision) => decision.id === choiceCommand.decisionId)?.choice;
      // The Ask surface may win the same human submission. Accept that exact
      // saved choice, but never rewrite it or reuse a request id with new input.
      if (!current || current.archived || current.commands.some((item) => item.requestId === choiceCommand.requestId) || !choice
        || choice.optionId !== choiceCommand.optionId || choice.prediction !== choiceCommand.prediction
        || choice.confidence !== choiceCommand.confidence || choice.reason !== choiceCommand.reason) throw error;
      task = current;
    }
    if (action === 'choose-decision' && typeof command.decisionId === 'string') {
      let decisionDelivery: CoevolutionDecisionDelivery;
      try {
        decisionDelivery = resolveCoevolutionDecisionBridge(task, command.decisionId);
      } catch {
        decisionDelivery = {
          status: 'unavailable',
          message: 'Your choice is saved, but it could not reach the waiting Agent. Retry delivery or continue in the conversation.',
        };
      }
      return noStore({ ...taskView(root, task), decisionDelivery });
    }
    return noStore(taskView(root, task));
  } catch (error) {
    return coevolutionFailure(error);
  } finally {
    if (action === 'confirm-correction' || action === 'resolve-agreement') {
      services.knowledgeWrites?.onChanged?.({ treeChanged: true, paths: [] });
    }
  }
}

// ── /api/echo/inquiries ──────────────────────────────────────────────────

const createInquiryInput = completedSourceSelection
  .extend({ requestId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/), locale: z.enum(['en', 'zh']) })
  .strict();

function inquiryView(root: string, id: string) {
  const inquiry = getInquiry(root, id);
  if (!inquiry) throw new LearningError('not-found', 'Question not found.');
  return { inquiry, runs: inquiryRuns(root, inquiry) };
}

export function handleEchoInquiriesGet(ctx: Ctx): MindosServerResponse {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const { query, services } = ctx;
    if ([...query.keys()].some((key) => key !== 'id')) throw new LearningError('invalid', 'Choose a question.');
    const id = query.get('id');
    return noStore(id ? inquiryView(services.mindRoot, id) : listInquiries(services.mindRoot));
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoInquiriesPost(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const { request, services } = ctx;
    const parsed = createInquiryInput.safeParse(await readStudyBody(request));
    if (!parsed.success) throw new LearningError('invalid', 'Choose a completed source reply.');
    const input = parsed.data;
    const source = readCompletedReply(services, input);
    if (!source.question) throw new LearningError('invalid', 'This reply has no preceding user question.');
    const inquiry = createInquiry(services.mindRoot, {
      requestId: input.requestId,
      locale: input.locale,
      source: {
        sessionId: input.sessionId,
        messageIndex: input.messageIndex,
        messageHash: input.messageHash,
        quote: source.text.trim().slice(0, 1000),
        question: source.question.slice(0, 4000),
        questionHash: sourceHash(source.question),
      },
    });
    return noStore({ inquiry, runs: [] });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoInquiriesPatch(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const root = ctx.services.mindRoot;
    const { id, ...command } = await readStudyBody(ctx.request);
    if (typeof id !== 'string') throw new LearningError('invalid', 'Choose a question.');
    if (command.action === 'prepare') {
      const { action: _action, ...input } = command;
      const prepared = prepareInquiry(root, id, input);
      return noStore({ ...prepared, runs: inquiryRuns(root, prepared.inquiry) });
    }
    const inquiry = updateInquiry(root, id, command);
    return noStore({ inquiry, runs: inquiryRuns(root, inquiry) });
  } catch (error) {
    return learningFailure(error);
  }
}

export function handleEchoInquiryMethodsGet(ctx: Ctx): MindosServerResponse {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    if (ctx.url.search) throw new LearningError('invalid', 'Method selection does not accept query parameters.');
    return noStore({ methods: inquiryMethodOptions(ctx.services.mindRoot) });
  } catch (error) {
    return learningFailure(error);
  }
}
