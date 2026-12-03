import path from 'path';
import { getMindRoot } from '@/lib/fs';
import type { AgentPermissionMode } from '@/lib/types';
import { readSettings } from '@/lib/settings';
import { findUserOverride } from '@/lib/acp/agent-descriptors';
import { en as i18nEn, zh as i18nZh } from '@/lib/i18n';
import { apiError, ErrorCodes } from '@/lib/errors';
import { getProjectRoot } from '@/lib/project-root';
import {
  buildMindosAgentInitialization,
  composeMindosTurnPrompt,
  createMindosUploadedFileParts,
  describeMindosAttachmentLimitError,
  findOversizedUploadedFiles,
  normalizeMindosAgentStepLimit,
  resolveMindosTurnMode,
} from '@geminilight/mindos/agent/turn';
import {
  buildAgentRuntimeEnv,
  createMindosRuntimeImageAttachments,
  createMindosRuntimeUploadedFileAttachments,
} from '@geminilight/mindos/agent/runtime';
import {
  buildMindosContextPrompt,
  buildMindosSystemPrompt,
  createMindosSessionContextSignature,
  normalizeMindosSelectedSkills,
  type MindosAgentInitializationContext,
  type AgentRunCapsuleRequest,
  claimAgentRunCapsuleRecoveryPlan,
  getAgentRunCapsuleRecoveryPlan,
} from '@geminilight/mindos/agent';
import {
  resolveSkillFile,
  resolveSkillReference,
} from '@/lib/agent/skill-resolver';
import { listAgentRuns } from '@geminilight/mindos/agent/ledger/run-ledger';
import type { MindosPermissionMode } from '@geminilight/mindos/agent/mindos-pi/permission';
import { toMindosUiAgentMessages } from '@/lib/agent/to-agent-messages';
import {
  readPersistedAgentSession,
  resolveSessionContext,
  SessionContextResolutionError,
} from '@/lib/session-context-server';
import { prependMindosSseStatusEvent } from './turn-sse';
import { assistantTurnPermissionMode, resolveMindosAssistant, withAcpHostSettings } from '@geminilight/mindos/server';
import {
  getLastUserContent,
  getLastUserImages,
  getLastUserSkillName,
  normalizeAcpRuntimeOptions,
  normalizeAgentMode,
  normalizeAgentPermissionMode,
  normalizeAgentSessionTurnBody,
  agentRunCapsuleRecoveryPlanToTurnBody,
  normalizeAssistantId,
  normalizeMindosAgentOptions,
  normalizeNativeRuntimeOptions,
  validateAgentTurnRequestContract,
  validateAgentMode,
  validateAgentPermissionMode,
  validateAcpRuntimeOptions,
  validateMindosAgentOptions,
  validateNativeRuntimeOptions,
  type AgentSessionTurnRouteContext,
  type AgentTurnRequestBody,
  type AgentTurnRequestContext,
} from './turn-request';
import {
  acpAgentFromLegacySelection,
  acpAgentFromRuntime,
  isMindosRuntimeSelection,
  nativeAgentRuntimeFromSelection,
  resolveAvailableNativeRuntime,
  validateRuntimeBindingMatchesSelection,
} from './runtime-selection';
import { resolveRuntimeTurnLane } from './turn-runtime-lane';
import { enforceSelectedSkillRuntimeMatches } from './skill-runtime-enforcement';
import {
  expandAttachedFiles,
  createMindosFileContextSignature,
  fileContextForPrompt,
  fileContextRunMetadata,
  loadAttachedFileContext,
  readKnowledgeText,
  recallMindosTurnKnowledgeWithReceipt,
  sessionContextRunMetadata,
  shouldInjectFileContext,
  shouldInjectSessionContext,
  type ContextSignatureTarget,
} from './turn-context';
import { capsuleRuntimeBinding, type AgentTurnCapsuleSeed } from './turn-capsule';
import { resolveCoevolutionTurnContext } from '@/lib/agent/coevolution-context';

// generateSkillsXml is in lib/agent/skills-xml.ts (not inline: Next.js route export constraints)


// skillDirCandidates, resolveSkillFile, resolveSkillReference, readAbsoluteFile
// → @/lib/agent/skill-resolver

// toPiCustomToolDefinitions adapter removed — KB tools now registered via kb-extension.ts

// ---------------------------------------------------------------------------
// POST /api/agent/sessions/:sessionId/turns
// ---------------------------------------------------------------------------

export async function handleAgentTurnRouteRequest(req: Request) {
  let body: AgentTurnRequestBody;
  try {
    body = await req.json() as AgentTurnRequestBody;
  } catch {
    return apiError(ErrorCodes.INVALID_REQUEST, 'Invalid JSON body', 400);
  }

  return runAgentTurnRequestBody(body, {
    headers: req.headers,
    signal: req.signal,
    request: req,
  });
}

export async function handleAgentSessionTurnRouteRequest(
  req: Request,
  context: AgentSessionTurnRouteContext = {},
) {
  const sessionId = await resolveAgentSessionRouteId(context);
  if (!sessionId) {
    return apiError(ErrorCodes.INVALID_REQUEST, 'sessionId is required', 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return apiError(ErrorCodes.INVALID_REQUEST, 'Invalid JSON body', 400);
  }

  const recoveryPlanId = req.headers.get('x-mindos-recovery-plan-id')?.trim();
  const recoveryPlan = recoveryPlanId
    ? getAgentRunCapsuleRecoveryPlan(getMindRoot(), recoveryPlanId)
    : null;
  if (recoveryPlanId && !recoveryPlan) {
    return apiError(ErrorCodes.CONFLICT, 'Recovery plan is missing, expired, or corrupt.', 409);
  }
  if (recoveryPlan?.action === 'rollback') {
    return apiError(ErrorCodes.CONFLICT, 'Rollback plans must be applied through the artifact review flow.', 409);
  }
  if (recoveryPlan?.targetChatSessionId && recoveryPlan.targetChatSessionId !== sessionId) {
    return apiError(ErrorCodes.CONFLICT, 'Recovery plan targets a different chat session.', 409);
  }
  const body = recoveryPlan
    ? { ok: true as const, body: agentRunCapsuleRecoveryPlanToTurnBody(recoveryPlan, sessionId) }
    : normalizeAgentSessionTurnBody(rawBody, sessionId);
  if (!body.ok) return apiError(ErrorCodes.INVALID_REQUEST, body.message, 400);
  const effortNotice = 'effortNotice' in body ? body.effortNotice : undefined;

  return runAgentTurnRequestBody(body.body, {
    headers: req.headers,
    signal: req.signal,
    request: req,
    ...(effortNotice ? { effortNotice } : {}),
    ...(recoveryPlan ? {
      capsuleRecovery: {
        planId: recoveryPlan.id,
        runId: `recovery-${recoveryPlan.id}`,
        sourceCapsuleId: recoveryPlan.sourceCapsuleId,
        action: recoveryPlan.action,
      },
    } : {}),
  });
}

async function resolveAgentSessionRouteId(context: AgentSessionTurnRouteContext): Promise<string | undefined> {
  const params = await context.params;
  return typeof params?.sessionId === 'string' && params.sessionId.trim()
    ? params.sessionId.trim()
    : undefined;
}

export async function runAgentTurnRequestBody(
  body: AgentTurnRequestBody,
  requestContext: AgentTurnRequestContext = {},
) {
  const requestHeaders = requestContext.headers ?? new Headers();
  const requestSignal = requestContext.signal ?? new AbortController().signal;

  const { messages, currentFile, attachedFiles: rawAttached, uploadedFiles } = body;
  const contractError = validateAgentTurnRequestContract(body);
  if (contractError) return contractError;
  const agentModeError = validateAgentMode(body.agentMode);
  if (agentModeError) return agentModeError;
  const permissionModeError = validateAgentPermissionMode(body.permissionMode);
  if (permissionModeError) return permissionModeError;
  const requestedAgentMode = normalizeAgentMode(body.agentMode) ?? 'default';
  const requestPermissionModeInput = normalizeAgentPermissionMode(body.permissionMode);
  const mindosUiMessages = toMindosUiAgentMessages(messages);
  const runtimeBindingError = validateRuntimeBindingMatchesSelection(body.selectedRuntime, body.runtimeBinding);
  if (runtimeBindingError) return apiError(ErrorCodes.INVALID_REQUEST, runtimeBindingError, 400);
  const selectedNativeRuntime = nativeAgentRuntimeFromSelection(body.selectedRuntime, body.runtimeBinding);
  const legacySelectedAcpAgent = acpAgentFromLegacySelection(body.selectedAcpAgent);
  const selectedAcpAgent = selectedNativeRuntime || body.selectedRuntime === null || isMindosRuntimeSelection(body.selectedRuntime)
    ? null
    : (acpAgentFromRuntime(body.selectedRuntime) ?? legacySelectedAcpAgent);
  const attachedFiles = Array.isArray(rawAttached) ? expandAttachedFiles(rawAttached) : rawAttached;
  const assistantId = normalizeAssistantId(body.assistantId);
  // assistantId means "this assistant runs the turn", the same lookup as an
  // assistant run and the Product Server (a local file or a built-in assistant).
  const wantsAssistant = Boolean(assistantId && assistantId !== 'mindos');
  const activeAssistant = requestContext.activeAssistant
    ?? (wantsAssistant ? resolveMindosAssistant(assistantId!, { mindRoot: getMindRoot() }) ?? undefined : undefined);
  if (wantsAssistant && !activeAssistant) {
    return apiError(ErrorCodes.INVALID_REQUEST, `Assistant not found: ${assistantId}`, 400);
  }
  const nativeRuntimeOptionsError = validateNativeRuntimeOptions(body.runtimeOptions);
  if (nativeRuntimeOptionsError) return nativeRuntimeOptionsError;
  const acpRuntimeOptionsError = validateAcpRuntimeOptions(body.acpRuntimeOptions);
  if (acpRuntimeOptionsError) return acpRuntimeOptionsError;
  const mindosAgentOptionsError = validateMindosAgentOptions(body.agentOptions);
  if (mindosAgentOptionsError) return mindosAgentOptionsError;
  const nativeRuntimeOptions = normalizeNativeRuntimeOptions(body.runtimeOptions);
  const acpRuntimeOptions = normalizeAcpRuntimeOptions(body.acpRuntimeOptions);
  const mindosAgentOptions = normalizeMindosAgentOptions(body.agentOptions);
  const requestPermissionMode = assistantTurnPermissionMode(requestPermissionModeInput, activeAssistant, wantsAssistant ? assistantId : undefined);
  const lastUserContent = getLastUserContent(messages);
  // Shared with the standalone Product Server (core agent/turn/prepare.ts).
  const turnMode = resolveMindosTurnMode({
    requestedMode: requestedAgentMode,
    requestedPermissionMode: requestPermissionMode,
    prompt: lastUserContent,
  });
  const resolvedAgentMode = { mode: turnMode.agentMode, prompt: turnMode.prompt };
  const agentMode = turnMode.agentMode;
  const effectivePermissionMode = turnMode.effectivePermissionMode;
  const permissionPolicy = turnMode.permissionPolicy;
  const nativePermissionMode = effectivePermissionMode;
  const agentModeContract = turnMode.modeContract;
  const chatSessionId = typeof body.chatSessionId === 'string' && body.chatSessionId.trim()
    ? body.chatSessionId.trim()
    : undefined;
  const mindRoot = getMindRoot();
  const claimRecoveryPlan = () => {
    if (!requestContext.capsuleRecovery) return null;
    try {
      claimAgentRunCapsuleRecoveryPlan(
        mindRoot,
        requestContext.capsuleRecovery.planId,
        requestContext.capsuleRecovery.runId,
      );
      return null;
    } catch (error) {
      return apiError(
        ErrorCodes.CONFLICT,
        error instanceof Error ? error.message : 'This recovery plan has already started.',
        409,
        { context: { runId: requestContext.capsuleRecovery.runId } },
      );
    }
  };
  const projectRoot = getProjectRoot();
  const priorSession = readPersistedAgentSession(chatSessionId);
  const recentSessionRuns = chatSessionId ? listAgentRuns({ chatSessionId, limit: 20 }) : [];
  const priorRuns = recentSessionRuns
    .map((run) => ({
      cwd: run.cwd,
      archiveSessionId: run.archive?.sessionId,
      externalSessionId: typeof run.metadata?.externalSessionId === 'string'
        ? run.metadata.externalSessionId
        : undefined,
    }));
  const requestExternalSessionId = body.runtimeBinding
    && (!body.runtimeBinding.status || body.runtimeBinding.status === 'active')
    && typeof body.runtimeBinding.externalSessionId === 'string'
    && body.runtimeBinding.externalSessionId.trim()
    ? body.runtimeBinding.externalSessionId.trim()
    : undefined;
  // Context omission is keyed on the runtime session this turn will resume:
  // native/ACP lanes through the request binding, the embedded Pi lane
  // through the chat session (its runtime session is resumed server-side).
  const contextSignatureTarget: ContextSignatureTarget = {
    runtimeId: selectedNativeRuntime?.id ?? selectedAcpAgent?.id ?? 'mindos',
    ...(requestExternalSessionId ? { externalSessionId: requestExternalSessionId } : {}),
    ...(!selectedNativeRuntime && !selectedAcpAgent ? { resumesChatSession: true } : {}),
  };
  let sessionContext: ReturnType<typeof resolveSessionContext>;
  try {
    sessionContext = resolveSessionContext({
      requestedWorkDir: body.workDir,
      requestedSelection: body.contextSelection,
      mindRoot,
      projectRoot,
      priorSession,
      requestRuntimeBinding: body.runtimeBinding,
      requestExternalSessionId,
      priorRuns,
      env: process.env,
    });
  } catch (error) {
    if (error instanceof SessionContextResolutionError) {
      return apiError(ErrorCodes.CONFLICT, error.message, 409, { issueCode: error.code });
    }
    throw error;
  }
  const executionCwd = sessionContext.resolvedWorkDir.path;
  const sessionContextSignature = createMindosSessionContextSignature({
    sessionWorkDir: sessionContext.resolvedWorkDir,
    sessionContextSelection: sessionContext.resolvedSelection,
    sessionContextIssues: sessionContext.issues,
  });
  const includeSessionContext = shouldInjectSessionContext({
    chatSessionId,
    signature: sessionContextSignature,
    priorRuns: recentSessionRuns,
    target: contextSignatureTarget,
  });

  // Diagnostic: log attached files so silent failures are visible
  if (Array.isArray(attachedFiles) && attachedFiles.length > 0) {
    console.log(`[agent-turn] permission=${permissionPolicy.mode} attachedFiles=${JSON.stringify(attachedFiles)} currentFile=${currentFile ?? 'none'}`);
  }

  // Read agent config from settings
  const serverSettings = readSettings();
  const agentConfig = serverSettings.agent ?? {};
  const nativeRuntimeOverrideEnv = selectedNativeRuntime
    ? findUserOverride(
      selectedNativeRuntime.kind === 'codex' ? 'codex-acp' : 'claude',
      serverSettings.acpAgents,
    )?.env ?? {}
    : {};
  const nativeRuntimeEnv = selectedNativeRuntime
    ? buildAgentRuntimeEnv({
      settings: serverSettings.agentRuntimeEnv,
      overrideEnv: nativeRuntimeOverrideEnv,
    }).env
    : undefined;
  const acpRuntimeEnvOverlay = selectedAcpAgent
    ? withAcpHostSettings(selectedAcpAgent.id, {} as { env?: Record<string, string> }, { settings: serverSettings }).env
    : undefined;
  let verifiedNativeRuntime = selectedNativeRuntime;
  if (selectedNativeRuntime) {
    const { runtime, unavailableReason } = await resolveAvailableNativeRuntime(selectedNativeRuntime);
    if (unavailableReason) {
      return apiError(ErrorCodes.INVALID_REQUEST, unavailableReason, 409);
    }
    verifiedNativeRuntime = runtime;
  }
  const runtimeLane = resolveRuntimeTurnLane({
    verifiedNativeRuntime,
    selectedAcpAgent,
  });

  // Surface the reasoning-effort fallback notice (session-turn normalisation)
  // as one visible SSE `status` frame ahead of the lane's own output.
  const finishLane = (lane: Promise<Response>): Promise<Response> => lane.then(
    (response) => prependMindosSseStatusEvent(response, requestContext.effortNotice),
  );

  const capsuleSeed = (retrievalMetadata: Record<string, unknown>): AgentTurnCapsuleSeed => {
    const runtime = runtimeLane.kind === 'native'
      ? { kind: runtimeLane.runtimeKind, id: verifiedNativeRuntime!.id, name: verifiedNativeRuntime!.name }
      : runtimeLane.kind === 'acp'
        ? { kind: 'acp' as const, id: selectedAcpAgent!.id, name: selectedAcpAgent!.name }
        : { kind: 'mindos' as const, id: 'mindos', name: 'MindOS' };
    const receiptId = typeof retrievalMetadata.retrievalReceiptId === 'string'
      ? retrievalMetadata.retrievalReceiptId
      : undefined;
    const assetIds = Array.isArray(retrievalMetadata.retrievalSelectedAssetIds)
      ? retrievalMetadata.retrievalSelectedAssetIds.filter((value): value is string => typeof value === 'string')
      : [];
    const binding = body.runtimeBinding && typeof body.runtimeBinding.externalSessionId === 'string'
      ? capsuleRuntimeBinding({
        kind: body.runtimeBinding.runtime,
        runtimeId: body.runtimeBinding.runtimeId,
        externalSessionId: body.runtimeBinding.externalSessionId,
        cwd: body.runtimeBinding.cwd,
        status: body.runtimeBinding.status,
        updatedAt: body.runtimeBinding.updatedAt,
      })
      : null;
    const request: AgentRunCapsuleRequest = {
      messages: structuredClone(messages) as unknown as Array<Record<string, unknown>>,
      runtime,
      runtimeBinding: binding,
      agentMode,
      permissionMode: effectivePermissionMode,
      ...(runtimeLane.kind === 'native' && nativeRuntimeOptions.modelOverride
        ? { model: nativeRuntimeOptions.modelOverride }
        : typeof body.modelOverride === 'string' && body.modelOverride.trim()
          ? { model: body.modelOverride.trim() }
          : {}),
      ...(runtimeLane.kind === 'native' && nativeRuntimeOptions.reasoningEffort
        ? { thinkingEffort: nativeRuntimeOptions.reasoningEffort }
        : runtimeLane.kind === 'mindos-pi'
          ? { thinkingEffort: thinkingLevel }
          : {}),
      context: {
        ...(currentFile ? { currentFile } : {}),
        attachedFiles: Array.isArray(attachedFiles) ? [...attachedFiles] : [],
        uploadedFiles: Array.isArray(uploadedFiles) ? structuredClone(uploadedFiles) : [],
        receiptIds: [...new Set([...(receiptId ? [receiptId] : []), ...(Array.isArray(retrievalMetadata.retrievalReceiptIds) ? retrievalMetadata.retrievalReceiptIds.filter((value): value is string => typeof value === 'string') : [])])],
        assetIds,
      },
      options: {
        ...(body.maxSteps !== undefined ? { maxSteps: body.maxSteps } : {}),
        ...(assistantId ? { assistantId } : {}),
        ...(body.providerOverride ? { providerOverride: body.providerOverride } : {}),
        ...(body.workDir ? { workDir: structuredClone(body.workDir) } : {}),
        ...(body.contextSelection ? { contextSelection: structuredClone(body.contextSelection) } : {}),
        ...(Object.keys(nativeRuntimeOptions).length > 0 ? { runtimeOptions: structuredClone(nativeRuntimeOptions) } : {}),
        ...(Object.keys(acpRuntimeOptions).length > 0 ? { acpRuntimeOptions: structuredClone(acpRuntimeOptions) } : {}),
        ...(Object.keys(mindosAgentOptions).length > 0 ? { agentOptions: structuredClone(mindosAgentOptions) } : {}),
      },
    };
    return {
      ...(requestContext.capsuleRecovery ? { runId: requestContext.capsuleRecovery.runId } : {}),
      mindRoot,
      source: requestContext.capsuleRecovery ? 'recovery' : 'interactive',
      request,
      provenance: {
        cwd: executionCwd,
        ...(requestContext.capsuleRecovery ? {
          parentCapsuleId: requestContext.capsuleRecovery.sourceCapsuleId,
          recoveryAction: requestContext.capsuleRecovery.action,
        } : {}),
      },
    };
  };

  // Detect locale from Accept-Language header for i18n status messages
  const acceptLang = requestHeaders.get('accept-language') ?? '';
  const t = acceptLang.startsWith('zh') ? i18nZh.ask : i18nEn.ask;
  const stepLimit = normalizeMindosAgentStepLimit({
    requestedMaxSteps: body.maxSteps,
    agentMaxSteps: agentConfig.maxSteps,
  });
  const enableThinking = mindosAgentOptions.enableThinking ?? agentConfig.enableThinking ?? false;
  const thinkingLevel = mindosAgentOptions.thinkingLevel
    ?? agentConfig.thinkingLevel
    ?? (enableThinking ? 'medium' : 'off');
  const thinkingBudget = mindosAgentOptions.thinkingBudget ?? agentConfig.thinkingBudget ?? 5000;
  const contextStrategy = agentConfig.contextStrategy ?? 'auto';

  const oversizedUploads = findOversizedUploadedFiles(uploadedFiles);
  if (oversizedUploads.length > 0) {
    return apiError(
      ErrorCodes.INVALID_REQUEST,
      describeMindosAttachmentLimitError(oversizedUploads),
      413,
      { issueCode: 'AI_ATTACHMENT_TOO_LARGE' },
    );
  }

  const uploadedParts = createMindosUploadedFileParts(uploadedFiles);
  const runtimeAttachments = [
    ...createMindosRuntimeUploadedFileAttachments(uploadedFiles),
    ...createMindosRuntimeImageAttachments(getLastUserImages(messages)),
  ];
  const selectedSkills = normalizeMindosSelectedSkills(undefined, getLastUserSkillName(messages));
  const skillRuntimeEnforcementError = await enforceSelectedSkillRuntimeMatches({
    selectedSkills,
    runtimeLane,
    selectedAcpAgent,
    mindRoot,
    projectRoot,
    serverSettings,
  });
  if (skillRuntimeEnforcementError) return skillRuntimeEnforcementError;
  const loadedFileContext = loadAttachedFileContext(attachedFiles, currentFile);
  const oversizedFileContextIssue = loadedFileContext.fileIssues?.find(issue => issue.code === 'content_too_large');
  if (oversizedFileContextIssue) {
    return apiError(
      ErrorCodes.INVALID_REQUEST,
      `${oversizedFileContextIssue.message} Split or shorten the file, then run again.`,
      413,
      { issueCode: 'AI_ATTACHMENT_TOO_LARGE' },
    );
  }
  const fileContextSignature = createMindosFileContextSignature(loadedFileContext);
  const includeFileContext = shouldInjectFileContext({
    chatSessionId,
    signature: fileContextSignature,
    priorRuns: recentSessionRuns,
    target: contextSignatureTarget,
  });
  const promptFileContext = fileContextForPrompt(loadedFileContext, includeFileContext);
  const fileContextMetadata = fileContextRunMetadata(fileContextSignature, includeFileContext, loadedFileContext);

  let coevolutionContext = '';
  let coevolutionRecallExclusions: string[] = [];
  try {
    const collaboration = await resolveCoevolutionTurnContext({
      mindRoot,
      chatSessionId,
      prompt: lastUserContent,
      interactiveTools: runtimeLane.kind === 'mindos-pi' && permissionPolicy.toolScope.kbWrite !== 'none' && permissionPolicy.toolScope.askUserQuestion,
    });
    coevolutionContext = collaboration.context;
    coevolutionRecallExclusions = collaboration.excludePaths;
    if (collaboration.receipt) Object.assign(fileContextMetadata, { coevolutionReceipt: collaboration.receipt });
  } catch (error) {
    return apiError(ErrorCodes.CONFLICT, error instanceof Error ? error.message : 'Could not load this task’s collaboration settings. Reopen the workspace and retry.', 409);
  }

  if (runtimeLane.kind !== 'mindos-pi') {
    const recall = await recallMindosTurnKnowledgeWithReceipt({
      mindRoot,
      chatSessionId,
      lastUserContent: resolvedAgentMode.prompt,
      currentFile,
      attachedFiles,
      sessionSpaces: sessionContext.resolvedSelection.spaces,
      activeRecall: agentConfig.activeRecall,
      excludePaths: coevolutionRecallExclusions,
      fileContext: promptFileContext,
    });
    const externalPromptBase = await buildMindosContextPrompt({
      prompt: resolvedAgentMode.prompt,
      mindRoot,
      fileContext: promptFileContext,
      uploadedParts,
      recalledKnowledge: recall.items,
      coevolutionContext,
      selectedSkills,
      includeSessionContext,
      sessionWorkDir: sessionContext.resolvedWorkDir,
      sessionContextSelection: sessionContext.resolvedSelection,
      sessionContextIssues: sessionContext.issues,
    });
    const externalPrompt = composeMindosTurnPrompt({
      contextPrompt: externalPromptBase,
      lane: 'external',
      modeContract: agentModeContract,
      selectedSkills,
      activeAssistant,
    });
    const sessionContextMetadata = sessionContextRunMetadata(sessionContextSignature, includeSessionContext);
    const externalTurnBase = {
      externalPrompt,
      chatSessionId,
      executionCwd,
      permissionPolicy,
      agentMode,
      agentModeContract,
      sessionContextMetadata,
      fileContextMetadata,
      retrievalMetadata: recall.metadata,
      sessionWorkDir: sessionContext.resolvedWorkDir,
      sessionContextSelection: sessionContext.resolvedSelection,
      assistantId,
      runtimeAttachments,
      selectedSkills,
      requestSignal,
      t,
      capsule: capsuleSeed(recall.metadata),
    };

    if (runtimeLane.kind === 'native') {
      const recoveryConflict = claimRecoveryPlan();
      if (recoveryConflict) return recoveryConflict;
      return finishLane(runtimeLane.runTurn({
        ...externalTurnBase,
        nativePermissionMode,
        nativeRuntimeOptions,
        nativeRuntimeEnv,
        requestContext,
      }));
    }

    const recoveryConflict = claimRecoveryPlan();
    if (recoveryConflict) return recoveryConflict;
    return finishLane(runtimeLane.runTurn({
      ...externalTurnBase,
      acpRuntimeOptions,
      acpRuntimeEnvOverlay,
      runtimeBinding: selectedAcpAgent ? body.runtimeBinding ?? null : null,
    }));
  }

  // The agent's initialization context (mindos skill, user preferences,
  // root and current-folder bootstrap files) is core's, shared with the
  // Product Server; Web only supplies file and skill access.
  const language = serverSettings.disabledSkills?.includes('mindos') ? 'zh' : 'en';
  const agentInitialization: MindosAgentInitializationContext = buildMindosAgentInitialization({
    readKnowledgeFile: (filePath) => readKnowledgeText(filePath),
    readSkillFile: (skillName, relPath) => {
      const skillInfo = resolveSkillFile(skillName, projectRoot, mindRoot);
      if (relPath === 'SKILL.md') return skillInfo.result.ok ? skillInfo.result.content : null;
      const reference = resolveSkillReference(relPath, skillInfo, skillName, projectRoot, mindRoot);
      return reference.ok ? reference.content : null;
    },
  }, { currentFile, language });

  const recall = await recallMindosTurnKnowledgeWithReceipt({
    mindRoot,
    chatSessionId,
    lastUserContent: resolvedAgentMode.prompt,
    currentFile,
    attachedFiles,
    sessionSpaces: sessionContext.resolvedSelection.spaces,
    activeRecall: agentConfig.activeRecall,
    excludePaths: coevolutionRecallExclusions,
    fileContext: promptFileContext,
  });
  const systemPromptBase = buildMindosSystemPrompt({
    mindRoot,
    activeAssistant,
    environment: {
      projectRoot,
      cwd: executionCwd,
    },
  });
  const commonTurnPrompt = await buildMindosContextPrompt({
    prompt: resolvedAgentMode.prompt,
    mindRoot,
    fileContext: promptFileContext,
    uploadedParts,
    recalledKnowledge: recall.items,
    coevolutionContext,
    agentInitialization,
    selectedSkills,
    includeSessionContext,
    sessionWorkDir: sessionContext.resolvedWorkDir,
    sessionContextSelection: sessionContext.resolvedSelection,
    sessionContextIssues: sessionContext.issues,
  });
  const turnPrompt = composeMindosTurnPrompt({
    contextPrompt: commonTurnPrompt,
    lane: 'mindos-pi',
    modeContract: agentModeContract,
    selectedSkills,
  });
  const systemPrompt = systemPromptBase;

  // Log system prompt size for diagnosing context truncation issues (e.g. Ollama)
  console.log(`[agent-turn] systemPrompt=${systemPrompt.length} chars (~${Math.ceil(systemPrompt.length / 4)} tokens)`);

  const sessionContextMetadata = sessionContextRunMetadata(sessionContextSignature, includeSessionContext);
  const recoveryConflict = claimRecoveryPlan();
  if (recoveryConflict) return recoveryConflict;
  return finishLane(runtimeLane.runTurn({
    mindosUiMessages,
    systemPrompt,
    turnPrompt,
    providerOverride: body.providerOverride,
    modelOverride: typeof body.modelOverride === 'string' ? body.modelOverride : undefined,
    projectRoot,
    mindRoot,
    executionCwd,
    agentConfig: {
      enableThinking,
      thinkingLevel,
      thinkingBudget,
      contextStrategy,
    },
    serverSettings,
    permissionPolicy,
    chatSessionId,
    agentMode,
    agentModeContract,
    sessionContextMetadata,
    fileContextMetadata,
    retrievalMetadata: recall.metadata,
    sessionWorkDirPath: sessionContext.resolvedWorkDir.path,
    sessionSpaces: sessionContext.resolvedSelection.spaces.map((space) => space.path),
    sessionAssistants: sessionContext.resolvedSelection.assistants.map((assistant) => assistant.id),
    assistantId,
    requestSignal,
    stepLimit,
    t,
    capsule: capsuleSeed(recall.metadata),
  }));
}
