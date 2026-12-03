import { listLocalAssistants } from './handlers/assistants.js';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createStandalonePiRuntime, type StandalonePiRuntimeInput } from './agent-runtime.js';
import { collectAllFilesFromMindRoot, getSkillRootsFromRuntime, readTextFileFromMindRoot, readRuntimeSettings, type MindosRuntimeSkillRoot } from './runtime.js';
import { buildMindosAgentInitialization } from '../agent/turn/initialization.js';
import { mindosTurnRecallCapsuleIds, recallMindosTurnKnowledgeWithReceipt, type MindosActiveRecallSettings } from '../knowledge/recall/turn-recall.js';
import type { MindosRecallHost } from '../knowledge/recall/active-recall.js';
import { fileURLToPath } from 'node:url';
import { getLastMindosUserSkillName, parseMindosAgentTurnRequest } from '../agent/turn/request.js';
import { composeMindosTurnPrompt, describeMindosAttachmentLimitError, findOversizedUploadedFiles, resolveCoevolutionTurnContext, resolveMindosTurnMode } from '../agent/turn/prepare.js';
import { normalizeMindosSelectedSkills } from '../agent/selected-skills.js';
import { type MindosActiveAssistantPrompt, buildMindosContextPrompt, createMindosActiveAssistantPrompt, createMindosSessionContextSignature, prependMindosActiveAssistantPrompt, parseMindosAssistantMarkdownPrompt } from '../agent/prompt/index.js';
import { expandMindosAgentAttachedFiles, loadMindosAgentFileContext, normalizeMindosAgentStepLimit, type MindosUiAgentMessage } from '../agent/turn/index.js';
import { executeAgentTurn, executeMindosPiRuntimeTurn } from '../agent/turn/execute.js';
import type { MindOSSSEvent } from '../agent/turn/sse.js';
import { createNativeRuntimeLane, createAcpRuntimeLane } from '../agent/runtime/lane-adapters.js';
import { createMindosRuntimeImageAttachments, createMindosRuntimeUploadedFileAttachments } from '../agent/runtime/attachments.js';
import { createServerAcpLaneDeps } from './acp-lane-deps.js';
import { resolveMindosPiSessionDir } from '../agent/mindos-pi/session-store.js';
import { MindosTurnRequestError } from '../agent/turn/request-error.js';
import { resolveAvailableNativeRuntime } from './handlers/turn-runtime-check.js';
import type { AgentRuntimeDetectionServices } from './handlers/agent-runtimes.js';
import { MINDOS_CLIENT_PRESENCE_PORT } from '../agent/runtime/client-presence.js';
import { listAgentRuns } from '../agent/ledger/run-ledger.js';
import type { AgentRunRecord } from '../agent/ledger/run-ledger-types.js';
import {
  createMindosFileContextSignature, fileContextForPrompt, fileContextRunMetadata,
  sessionContextRunMetadata, shouldInjectFileContext, shouldInjectSessionContext, type ContextSignatureTarget,
} from '../agent/turn/context.js';
import { readPersistedAgentSession, resolveSessionContext, SessionContextResolutionError, type SessionContextResolution } from './session-context.js';

type Options = Pick<StandalonePiRuntimeInput, 'mindRoot' | 'homeDir' | 'runtimeRoot' | 'readSettings' | 'createRuntime'> & {
  /** The knowledge base search (hybrid when embeddings are on) used for automatic recall; no recall without it. */
  search?: MindosRecallHost['search'];
  /** Runtime detectors for the pre-turn Codex / Claude Code check (the host's, so it shares the picker's cache). */
  runtimeDetection?: () => AgentRuntimeDetectionServices;
};

/** The installed package, whose skills/ holds the built-in mindos skill. */
const STANDALONE_RUNTIME_ROOT = fileURLToPath(new URL('../..', import.meta.url).href);

/** `skill/relativePath` from the first skill root that has it (same order the agent loads skills). */
function readSkillFileFromRoots(roots: MindosRuntimeSkillRoot[], skill: string, relativePath: string): string | null {
  for (const root of roots) {
    const file = path.join(root.path, skill, relativePath);
    if (existsSync(file)) {
      try { return readFileSync(file, 'utf-8'); } catch { /* try the next root */ }
    }
  }
  return null;
}

/** Default HTTP host, using the same execution lifecycle as IM and automation. */
/** What the host already resolved for this turn (an assistant run passes the assistant it chose). */
export type StandaloneTurnExtras = { activeAssistant?: MindosActiveAssistantPrompt };

export function createStandaloneAgentTurnStream(options: Options): (body: unknown, extras?: StandaloneTurnExtras) => AsyncIterable<MindOSSSEvent> {
  return async function* (body, extras = {}) {
    // The client going away is not a stop request: the run keeps going for the
    // reattach grace (agent/runtime/client-presence.ts), like on the Web host,
    // and only then is canceled through the ledger. Stop is /api/agent-runs/cancel.
    const client = new AbortController();
    let closed = false;
    let sentError = false;
    const stream = new ReadableStream<MindOSSSEvent>({
      start(controller) {
        const send = (event: MindOSSSEvent) => {
          if (closed) return;
          if (event.type === 'error') sentError = true;
          controller.enqueue(event);
        };
        void runStandaloneTurn(options, body, extras, client.signal, send).then(() => {
          if (!closed) { closed = true; controller.close(); }
        }, error => {
          if (closed) return;
          // A request the turn could not start with fails the stream itself, so
          // the HTTP route can answer it with a status (and drops the effort notice).
          if (error instanceof MindosTurnRequestError) { closed = true; controller.error(error); return; }
          if (!sentError) send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
          closed = true; controller.close();
        });
      },
      cancel() { closed = true; client.abort(); },
    });
    const reader = stream.getReader();
    try {
      for (;;) { const next = await reader.read(); if (next.done) break; yield next.value; }
    } finally { client.abort(); await reader.cancel(); reader.releaseLock(); }
  };
}

async function runStandaloneTurn(options: Options, raw: unknown, extras: StandaloneTurnExtras, requestSignal: AbortSignal, send: (event: MindOSSSEvent) => void): Promise<void> {
  const parsed = parseMindosAgentTurnRequest(raw);
  if (!parsed.ok) throw new MindosTurnRequestError(400, 'INVALID_REQUEST', parsed.message);
  const body = parsed.body;
  const settings = options.readSettings?.() ?? readRuntimeSettings({ homeDir: options.homeDir });
  const mindRoot = options.mindRoot;
  const homeDir = options.homeDir ?? homedir();
  const chatSessionId = body.chatSessionId?.trim() || undefined;
  // Same WorkDir / Space / Assistant rules as the Web host (server/session-context.ts):
  // the WorkDir must sit under an allowed root and stays locked once the chat has history.
  const recentSessionRuns = chatSessionId ? listAgentRuns({ chatSessionId, limit: 20 }) : [];
  const requestExternalSessionId = activeBindingSessionId(body.runtimeBinding);
  const sessionContext = resolveTurnSessionContext({
    body, mindRoot, homeDir, recentSessionRuns, requestExternalSessionId,
    projectRoot: process.env.MINDOS_PROJECT_ROOT?.trim() || options.runtimeRoot || STANDALONE_RUNTIME_ROOT,
  });
  const cwd = sessionContext.resolvedWorkDir.path;
  const messages = body.messages as MindosUiAgentMessage[];
  const lastUser = [...messages].reverse().find(message => message.role === 'user');
  if (!lastUser || (!lastUser.content?.trim() && !lastUser.images?.length)) throw new MindosTurnRequestError(400, 'INVALID_REQUEST', 'Agent turn needs a user message.');
  // A host-resolved assistant (built-in defaults have no file) wins; otherwise the id names a local assistant file.
  const localAssistant = !extras.activeAssistant && body.assistantId && body.assistantId !== 'mindos' ? listLocalAssistants(mindRoot).find(assistant => assistant.id === body.assistantId) : undefined;
  if (!extras.activeAssistant && body.assistantId && body.assistantId !== 'mindos' && !localAssistant) throw new MindosTurnRequestError(400, 'INVALID_REQUEST', `Assistant not found: ${body.assistantId}`);
  const assistantPrompt = extras.activeAssistant ?? (localAssistant ? createMindosActiveAssistantPrompt({
    ...localAssistant, instructions: parseMindosAssistantMarkdownPrompt(localAssistant.prompt.content ?? '').body,
  }) : undefined);
  const oversized = findOversizedUploadedFiles(body.uploadedFiles);
  if (oversized.length > 0) throw new MindosTurnRequestError(413, 'INVALID_REQUEST', describeMindosAttachmentLimitError(oversized), 'AI_ATTACHMENT_TOO_LARGE');
  // After every request check: a turn that cannot start must not have streamed anything yet.
  if (parsed.effortNotice) send({ type: 'status', message: parsed.effortNotice, visible: true });
  // Same mode / permission resolution as the Web host: /plan and /goal at the
  // start of the message switch mode, and Plan always runs read-only.
  const turnMode = resolveMindosTurnMode({
    requestedMode: body.agentMode,
    requestedPermissionMode: body.permissionMode ?? normalizePermissionMode(assistantPrompt?.permissionMode) ?? 'ask',
    prompt: lastUser.content ?? '',
  });
  const mode = turnMode.agentMode;
  const policy = turnMode.permissionPolicy;
  const selectedSkills = normalizeMindosSelectedSkills(undefined, getLastMindosUserSkillName(messages));
  const selected = body.selectedRuntime ?? (body.selectedAcpAgent ? { ...body.selectedAcpAgent, kind: 'acp' as const } : { id: 'mindos', name: 'MindOS', kind: 'mindos' as const });
  const coevolution = await resolveCoevolutionTurnContext({
    mindRoot, chatSessionId: body.chatSessionId, prompt: turnMode.prompt,
    interactiveTools: selected.kind === 'mindos' && policy.toolScope.kbWrite !== 'none' && policy.toolScope.askUserQuestion,
  });
  const attached = expandMindosAgentAttachedFiles(body.attachedFiles ?? [], () => collectAllFilesFromMindRoot(mindRoot));
  const loadedFileContext = loadMindosAgentFileContext(attached, body.currentFile, {
    readFile: file => readTextFileFromMindRoot(mindRoot, file),
    truncate: text => text.slice(0, 100_000), maxContentChars: 100_000,
  });
  // Context omission, as on the Web host: unchanged attached files and session
  // context are referenced rather than re-sent to the runtime session that
  // already saw them (embedded Pi resumes through the chat session, external
  // lanes through the request's runtime binding).
  const contextTarget: ContextSignatureTarget = {
    runtimeId: selected.kind === 'mindos' ? 'mindos' : selected.id,
    ...(requestExternalSessionId ? { externalSessionId: requestExternalSessionId } : {}),
    ...(selected.kind === 'mindos' ? { resumesChatSession: true } : {}),
  };
  const sessionContextSignature = createMindosSessionContextSignature({
    sessionWorkDir: sessionContext.resolvedWorkDir,
    sessionContextSelection: sessionContext.resolvedSelection,
    sessionContextIssues: sessionContext.issues,
  });
  const includeSessionContext = shouldInjectSessionContext({ chatSessionId, signature: sessionContextSignature, priorRuns: recentSessionRuns, target: contextTarget });
  const fileContextSignature = createMindosFileContextSignature(loadedFileContext);
  const includeFileContext = shouldInjectFileContext({ chatSessionId, signature: fileContextSignature, priorRuns: recentSessionRuns, target: contextTarget });
  const fileContext = fileContextForPrompt(loadedFileContext, includeFileContext);
  const contextMetadata = {
    ...sessionContextRunMetadata(sessionContextSignature, includeSessionContext),
    ...fileContextRunMetadata(fileContextSignature, includeFileContext, loadedFileContext),
  };
  const runMetadata = {
    ...contextMetadata,
    sessionWorkDir: cwd,
    sessionSpaces: sessionContext.resolvedSelection.spaces.map(space => space.path),
    sessionAssistants: sessionContext.resolvedSelection.assistants.map(assistant => assistant.id),
    ...(body.assistantId ? { assistantId: body.assistantId } : {}),
  };
  // The built-in agent's rules: the mindos skill, user preferences and the
  // bootstrap files, assembled by the same core function the Web host uses.
  // Automatic recall, the same core pipeline (and receipts) as the Web host.
  const recall = options.search
    ? await recallMindosTurnKnowledgeWithReceipt({ search: options.search, readFile: file => readTextFileFromMindRoot(mindRoot, file) }, {
      mindRoot, chatSessionId: body.chatSessionId, lastUserContent: turnMode.prompt,
      currentFile: body.currentFile, attachedFiles: attached, excludePaths: coevolution.excludePaths,
      sessionSpaces: sessionContext.resolvedSelection.spaces,
      activeRecall: (settings.agent as { activeRecall?: MindosActiveRecallSettings } | undefined)?.activeRecall,
      fileContext,
    })
    : null;
  const recallIds = recall ? mindosTurnRecallCapsuleIds(recall.metadata) : { receiptIds: [], assetIds: [] };
  const agentInitialization = selected.kind === 'mindos'
    ? buildMindosAgentInitialization({
      readKnowledgeFile: (file) => readTextFileFromMindRoot(mindRoot, file),
      readSkillFile: (skill, relativePath) => readSkillFileFromRoots(getSkillRootsFromRuntime({
        mindRoot, runtimeRoot: options.runtimeRoot ?? STANDALONE_RUNTIME_ROOT, homeDir: options.homeDir, settings,
      }), skill, relativePath),
    }, { currentFile: body.currentFile, language: settings.disabledSkills?.includes('mindos') ? 'zh' : 'en' })
    : undefined;
  const contextPrompt = await buildMindosContextPrompt({
    prompt: turnMode.prompt, mindRoot, fileContext, selectedSkills, coevolutionContext: coevolution.context,
    ...(recall?.items.length ? { recalledKnowledge: recall.items } : {}),
    ...(agentInitialization ? { agentInitialization } : {}),
    uploadedParts: body.uploadedFiles?.map(file => `${file.name}\n${file.content}`),
    includeSessionContext,
    sessionWorkDir: sessionContext.resolvedWorkDir,
    sessionContextSelection: sessionContext.resolvedSelection,
    sessionContextIssues: sessionContext.issues,
  });
  const promptLane = selected.kind === 'mindos' ? 'mindos-pi' as const : 'external' as const;
  // The standalone Pi runtime has no assistant-aware system prompt, so its
  // persona goes into the turn prompt; external agents get it from the composer.
  const prompt = composeMindosTurnPrompt({
    contextPrompt: promptLane === 'mindos-pi' && assistantPrompt ? prependMindosActiveAssistantPrompt(contextPrompt, assistantPrompt) : contextPrompt,
    lane: promptLane,
    modeContract: turnMode.modeContract,
    selectedSkills,
    activeAssistant: promptLane === 'external' ? assistantPrompt : undefined,
  });
  // Nothing has started yet, so a client that already left needs no grace.
  requestSignal.throwIfAborted();
  const capsuleRequest = { messages, runtime: selected, permissionMode: policy.permissionMode, agentMode: mode,
    context: { currentFile: body.currentFile, attachedFiles: body.attachedFiles ?? [], uploadedFiles: body.uploadedFiles ?? [], ...recallIds },
    options: { workDir: body.workDir, contextSelection: body.contextSelection, assistantId: body.assistantId, providerOverride: body.providerOverride, modelOverride: body.modelOverride, maxSteps: body.maxSteps, agentOptions: body.agentOptions, runtimeOptions: body.runtimeOptions, acpRuntimeOptions: body.acpRuntimeOptions },
  };
  if (selected.kind === 'mindos') {
    const configured = settings.agent && typeof settings.agent === 'object' ? settings.agent : {};
    const maxSteps = normalizeMindosAgentStepLimit({ requestedMaxSteps: body.maxSteps, agentMaxSteps: (configured as { maxSteps?: number }).maxSteps });
    const runtime = await createStandalonePiRuntime({ ...options, readSettings: () => settings, workDir: cwd, messages, turnPrompt: prompt,
      permissionMode: policy.permissionMode, agentConfig: { ...configured, ...body.agentOptions },
      providerOverride: body.providerOverride, modelOverride: body.modelOverride,
      ...(body.chatSessionId ? { runtimeSession: { sessionDir: resolveMindosPiSessionDir(homeDir, body.chatSessionId) } } : {}),
    });
    await executeMindosPiRuntimeTurn({ runtime, mindRoot, cwd, permissionMode: policy.permissionMode, agentMode: mode, capsuleRequest, maxSteps, requestSignal, disconnect: MINDOS_CLIENT_PRESENCE_PORT, chatSessionId: body.chatSessionId, metadata: runMetadata, send });
    return;
  }
  // Codex / Claude Code must be installed, signed in and resolvable before the turn starts (409 otherwise).
  let native = selected;
  if (selected.kind === 'codex' || selected.kind === 'claude') {
    const check = await resolveAvailableNativeRuntime({ id: selected.id, name: selected.name, kind: selected.kind },
      options.runtimeDetection?.() ?? { readSettings: () => settings as never });
    if (check.unavailableReason) throw new MindosTurnRequestError(409, 'INVALID_REQUEST', check.unavailableReason);
    native = { ...selected, ...(check.runtime?.binaryPath ? { binaryPath: check.runtime.binaryPath } : {}) };
  }
  const attachments = [...createMindosRuntimeImageAttachments(lastUser?.images), ...createMindosRuntimeUploadedFileAttachments(body.uploadedFiles)];
  const binding = body.runtimeBinding;
  const resume = binding?.runtime === selected.kind && binding.runtimeId === selected.id && (!binding.status || binding.status === 'active') ? binding.externalSessionId : undefined;
  const acpLaneDeps = createServerAcpLaneDeps();
  const lane = selected.kind === 'acp'
    ? createAcpRuntimeLane({ agent: selected, cwd, prompt, attachments, resumeExternalSessionId: resume, acpPermissionMode: policy.acpPermissionMode, runtimeOptions: body.acpRuntimeOptions ?? {} }, acpLaneDeps)
    : createNativeRuntimeLane({ runtime: { ...native, kind: selected.kind, externalSessionId: resume }, cwd, prompt, attachments, selectedSkills, permissionMode: policy.permissionMode, agentMode: mode, ...body.runtimeOptions }, { acp: acpLaneDeps });
  await executeAgentTurn(lane, {
    requestSignal, disconnect: MINDOS_CLIENT_PRESENCE_PORT, chatSessionId: body.chatSessionId,
    ledger: { agentKind: selected.kind === 'acp' ? 'acp' : 'native-runtime', runtimeId: selected.id, displayName: selected.name, permissionMode: policy.permissionMode, inputSummary: prompt, metadata: runMetadata },
    capsule: { mindRoot, source: 'interactive', request: capsuleRequest, provenance: { cwd } },
    modeContract: turnMode.modeContract,
    completionMetadata: contextMetadata,
  }, send);
}

/** The external session a turn resumes: an active request binding's id (Web's `requestExternalSessionId`). */
function activeBindingSessionId(binding: { status?: string; externalSessionId?: string } | null | undefined): string | undefined {
  if (!binding || (binding.status && binding.status !== 'active')) return undefined;
  return binding.externalSessionId?.trim() || undefined;
}

function resolveTurnSessionContext(input: {
  body: { chatSessionId?: string; workDir?: unknown; contextSelection?: unknown; runtimeBinding?: { externalSessionId?: string; cwd?: string } | null };
  mindRoot: string;
  projectRoot: string;
  homeDir: string;
  recentSessionRuns: AgentRunRecord[];
  requestExternalSessionId: string | undefined;
}): SessionContextResolution {
  const { body, homeDir } = input;
  try {
    return resolveSessionContext({
      requestedWorkDir: body.workDir,
      requestedSelection: body.contextSelection,
      mindRoot: input.mindRoot,
      projectRoot: input.projectRoot,
      // The same session store the Product Server's /api/agent-sessions routes use (services.ts).
      priorSession: readPersistedAgentSession(body.chatSessionId, { storePath: path.join(homeDir, '.mindos', 'sessions.json') }),
      requestRuntimeBinding: body.runtimeBinding,
      requestExternalSessionId: input.requestExternalSessionId,
      priorRuns: input.recentSessionRuns.map(run => ({
        cwd: run.cwd,
        archiveSessionId: run.archive?.sessionId,
        externalSessionId: typeof run.metadata?.externalSessionId === 'string' ? run.metadata.externalSessionId : undefined,
      })),
      env: process.env,
      homeDir,
    });
  } catch (error) {
    if (error instanceof SessionContextResolutionError) throw new MindosTurnRequestError(409, 'CONFLICT', error.message, error.code);
    throw error;
  }
}

function normalizePermissionMode(value: string | undefined): 'read' | 'ask' | 'auto' | 'full' | undefined {
  return value === 'read' || value === 'ask' || value === 'auto' || value === 'full' ? value : undefined;
}
