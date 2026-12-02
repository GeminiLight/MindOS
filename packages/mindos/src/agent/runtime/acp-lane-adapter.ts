import { randomUUID } from 'node:crypto';
import {
  runMindosAcpAgentTurn,
  type MindosAcpAgentTurnCloseOptions,
  type MindosAcpAgentTurnOptions,
  type MindosAcpAgentTurnPromptOptions,
  type MindosAcpAgentTurnResult,
  type MindosAcpAgentTurnSession,
  type MindosAcpAgentTurnSessionOptions,
  type MindosAcpSessionPoolKey,
  type MindosAcpSessionUpdate,
} from '../turn/acp-lane.js';
import type { MindOSSSEvent } from '../turn/index.js';
import { resolveMindosAgentTimeoutMs } from '../turn/retry.js';
import type { AcpPermissionEvent } from './acp-types.js';
import {
  appendMindosRuntimeAttachmentPathContext,
  materializeMindosRuntimeAttachments,
  type MindosRuntimeAttachment,
  type MindosRuntimeMaterializedAttachments,
  getMindosRuntimeAttachmentImages,
} from './attachments.js';
import { buildCodexAppServerEnv } from './codex-env.js';
import { renderCodexTextWithSkillMarkers, withClaudeSkillCommands } from './skill-markers.js';
import { runtimePermissionMode } from '../permission/runtime-modes.js';
import { errorFromRuntimeFailure } from './run-lane-shared.js';
import type {
  MindosNativeAgentTurnOptions,
  MindosNativeAgentTurnResult,
  MindosRuntimePermissionOption,
  MindosRuntimePermissionResult,
} from './run-lane-shared.js';
import type { AgentRunCapsuleRuntimeBinding } from '../capsules/types.js';
import {
  laneCapsuleRuntimeBinding,
  type LaneOpenInput,
  type LaneRunResult,
  type LaneSession,
  type LaneSink,
  type LaneTurnRequest,
  type RuntimeLane,
} from './lane-runner.js';

/**
 * The ACP lane adapter, and native runtimes (Codex, approval-gated Claude) run
 * through their official ACP adapters. Split from lane-adapters.ts so the
 * native turn entrypoint (`run.ts`) can reach it without an import cycle.
 */

export function compactStringEnv(
  env: Record<string, string | undefined> | undefined,
): Record<string, string> | undefined {
  if (!env) return undefined;
  const compact: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') compact[key] = value;
  }
  return Object.keys(compact).length > 0 ? compact : undefined;
}


// ─── ACP lane ───────────────────────────────────────────────────────────────

/**
 * Structural mirror of `AcpClientCallbacks['resolvePermissionRequest']`
 * (protocols/acp/subprocess.ts). The callback type itself lives in the
 * protocol host, which agent/runtime must not import (layering.test); the
 * wire event type comes through acp-types.ts.
 */
export type AcpLanePermissionResolver = (input: {
  event: AcpPermissionEvent;
  params: { toolCall?: unknown };
}) => Promise<{ outcome: { outcome: 'cancelled' } | { outcome: 'selected'; optionId: string } }>;

export type AcpLaneSessionOpenOptions = MindosAcpAgentTurnSessionOptions & {
  env?: Record<string, string>;
  resolvePermissionRequest?: AcpLanePermissionResolver;
};

export type AcpRuntimeLaneConfig = {
  agent: { id: string; name: string };
  cwd: string;
  /** The external prompt; attachments are materialized in open() and appended. */
  prompt: string;
  attachments: MindosRuntimeAttachment[];
  /** Seed capsule binding (`capsule.request.runtimeBinding`); finalized as-is until onSessionReady replaces it. */
  initialCapsuleBinding?: AgentRunCapsuleRuntimeBinding | null;
  resumeExternalSessionId?: string;
  acpPermissionMode: 'readonly' | 'ask' | 'auto' | 'full';
  envOverlay?: Record<string, string | undefined>;
  runtimeOptions: { modeId?: string; configValues?: Record<string, string> };
  errorMessage?: (error: Error) => string;
};

export type AcpRuntimeLaneDeps = {
  /** Defaults to the leaf `../turn/acp-lane.js`; hosts pass the barrel reference. */
  runAcpTurn?(options: MindosAcpAgentTurnOptions): Promise<MindosAcpAgentTurnResult>;
  createSession(agentId: string, options: AcpLaneSessionOpenOptions): Promise<MindosAcpAgentTurnSession>;
  loadSession(agentId: string, externalSessionId: string, options: AcpLaneSessionOpenOptions): Promise<MindosAcpAgentTurnSession>;
  promptStream(
    sessionId: string,
    prompt: string,
    onUpdate: (update: MindosAcpSessionUpdate) => void,
    options?: MindosAcpAgentTurnPromptOptions,
  ): Promise<void>;
  cancelPrompt?(sessionId: string): Promise<void>;
  closeSession(sessionId: string, options?: MindosAcpAgentTurnCloseOptions): Promise<void>;
  setMode?(sessionId: string, modeId: string): Promise<void>;
  setConfigOption?(sessionId: string, configId: string, value: string): Promise<void>;
  takePooledSession?(key: MindosAcpSessionPoolKey): MindosAcpAgentTurnSession | undefined;
  parkPooledSession?(sessionId: string, key: MindosAcpSessionPoolKey): Promise<boolean> | boolean;
  /** Point a live session's permission prompts at this turn; required to reuse pooled sessions. */
  setPermissionResolver?(sessionId: string, resolver: AcpLanePermissionResolver): void;
  /**
   * The launch fingerprint this turn's options would produce (same host
   * resolution as createSession: overrides, runtime env, MCP inheritance).
   * Required to reuse pooled sessions.
   */
  launchFingerprint?(agentId: string, options: AcpLaneSessionOpenOptions): Promise<string> | string;
};

export function acpPermissionEventOptionsToRuntimeOptions(
  event: AcpPermissionEvent,
): MindosRuntimePermissionOption[] {
  if (event.options.length === 0) {
    return [{ id: 'cancel', label: 'Cancel', intent: 'cancel', scope: 'once' }];
  }
  return event.options.map((option) => ({
    id: option.id,
    label: option.label,
    intent: option.kind.startsWith('reject') ? 'deny' as const : 'allow' as const,
    scope: option.kind.endsWith('_always') ? 'session' as const : 'once' as const,
  }));
}

export function acpPermissionResponseFromRuntimeResult(
  event: AcpPermissionEvent,
  result: MindosRuntimePermissionResult,
): { outcome: { outcome: 'cancelled' } | { outcome: 'selected'; optionId: string } } {
  if (result.cancelled || result.decisionIntent === 'cancel') {
    return { outcome: { outcome: 'cancelled' } };
  }
  const exact = event.options.find((option) => option.id === result.decision);
  if (exact) return { outcome: { outcome: 'selected', optionId: exact.id } };
  const wantsDeny = result.decisionIntent === 'deny';
  const wantsAlways = result.decisionScope === 'always' || result.decisionScope === 'session';
  const selected = wantsDeny
    ? event.options.find((option) => option.kind === (wantsAlways ? 'reject_always' : 'reject_once')) ??
      event.options.find((option) => option.kind.startsWith('reject'))
    : event.options.find((option) => option.kind === (wantsAlways ? 'allow_always' : 'allow_once')) ??
      event.options.find((option) => option.kind.startsWith('allow'));
  return selected
    ? { outcome: { outcome: 'selected', optionId: selected.id } }
    : { outcome: { outcome: 'cancelled' } };
}

type AcpLaneHandle = {
  materialized: MindosRuntimeMaterializedAttachments;
  prompt: string;
  /**
   * Inline image data for agents that accept it. The prompt text keeps carrying
   * the file paths regardless, so an agent without image support is unaffected.
   */
  images: Array<{ data: string; mimeType: string }>;
};

export function createAcpRuntimeLane(
  config: AcpRuntimeLaneConfig,
  deps: AcpRuntimeLaneDeps,
): RuntimeLane {
  return {
    kind: 'acp',
    async open(_input: LaneOpenInput): Promise<LaneSession> {
      const materialized = await materializeMindosRuntimeAttachments(config.attachments);
      const prompt = appendMindosRuntimeAttachmentPathContext(
        config.prompt,
        materialized.attachments,
        { includeImages: true },
      );
      const images = getMindosRuntimeAttachmentImages(materialized.attachments)
        .flatMap((image) => (image.data && image.mimeType
          ? [{ data: image.data, mimeType: image.mimeType }]
          : []));
      const handle: AcpLaneHandle = { materialized, prompt, images };
      return {
        kind: 'acp',
        runtimeId: config.agent.id,
        cwd: config.cwd,
        capsuleBinding: config.initialCapsuleBinding,
        handle,
      };
    },
    run: (session: LaneSession, turn: LaneTurnRequest, sink: LaneSink) => runAcpLaneSession(config, deps, session, turn, sink),
    async interrupt(_session: LaneSession): Promise<void> {
      // runMindosAcpAgentTurn cancels the in-flight prompt through the
      // caller-owned abort signal; there is no session handle outside run().
    },
    async close(session: LaneSession, _opts: { keepExternalSession: boolean }): Promise<void> {
      const handle = session.handle as AcpLaneHandle | undefined;
      await handle?.materialized.cleanup();
    },
  };
}

/** The part of the lane sink an ACP turn uses; a native turn run through ACP supplies just this. */
export type AcpLaneSink = Pick<LaneSink, 'send' | 'requestPermission' | 'permissionRunId' | 'updateRun'>;

/** One ACP turn on an opened lane session (the body of the ACP lane's `run`). */
export async function runAcpLaneSession(
  config: AcpRuntimeLaneConfig,
  deps: AcpRuntimeLaneDeps,
  session: LaneSession,
  turn: LaneTurnRequest,
  sink: AcpLaneSink,
): Promise<LaneRunResult> {
  const runAcpTurn = deps.runAcpTurn ?? runMindosAcpAgentTurn;
  const handle = session.handle as AcpLaneHandle;
    let hasContent = false;

    const applyRuntimeOptions = async (sessionId: string): Promise<void> => {
      if (config.runtimeOptions.modeId && deps.setMode) {
        await deps.setMode(sessionId, config.runtimeOptions.modeId);
      }
      const configValues = config.runtimeOptions.configValues ?? {};
      for (const [configId, value] of Object.entries(configValues)) {
        if (!configId.trim() || !value.trim()) continue;
        await deps.setConfigOption?.(sessionId, configId, value);
      }
    };
    const createAcpPermissionResolver = (): AcpLanePermissionResolver => (
      async ({ event, params }) => {
        const result = await sink.requestPermission({
          runtime: 'acp',
          toolCallId: event.toolCallId || event.requestId,
          toolName: event.toolName || 'ACP tool',
          input: params.toolCall ?? {},
          options: acpPermissionEventOptionsToRuntimeOptions(event),
          reason: 'ACP adapter requested permission for a tool call.',
        }, {
          signal: turn.signal,
          requestId: event.requestId,
          emitRequest: false,
          emitResolved: false,
        });
        return acpPermissionResponseFromRuntimeResult(event, result);
      }
    );
    const openOptions = (options: MindosAcpAgentTurnSessionOptions): AcpLaneSessionOpenOptions => {
      const { env: optionRawEnv, ...baseOptions } = options as MindosAcpAgentTurnSessionOptions & { env?: Record<string, string | undefined> };
      const optionEnv = compactStringEnv(optionRawEnv);
      const mergedEnv = compactStringEnv({ ...(config.envOverlay ?? {}), ...(optionEnv ?? {}) });
      return {
        ...baseOptions,
        ...(mergedEnv ? { env: mergedEnv } : {}),
        permissionMode: config.acpPermissionMode,
        resolvePermissionRequest: createAcpPermissionResolver(),
      };
    };

    const result = await runAcpTurn({
      agentId: config.agent.id,
      cwd: config.cwd,
      prompt: handle.prompt,
      ...(handle.images.length > 0 ? { images: handle.images } : {}),
      signal: turn.signal,
      permissionRunId: sink.permissionRunId,
      createSession: async (agentId, options) => {
        const created = await deps.createSession(agentId, openOptions(options));
        await applyRuntimeOptions(created.id);
        return created;
      },
      loadSession: async (agentId, existingSessionId, options) => {
        const loaded = await deps.loadSession(agentId, existingSessionId, openOptions(options));
        await applyRuntimeOptions(loaded.id);
        return loaded;
      },
      // Reuse a live session parked by a previous turn (skips the agent spawn
      // + handshake); apply this turn's runtime options to it. If the options
      // cannot be applied, close it and let the lane resume fresh.
      // A pooled agent keeps the permission policy and resolver it was started
      // with: reuse it only under the same mode (so tightening Auto to Ask
      // never inherits auto-approval), and point its prompts at this turn.
      acquireSession: async (key) => {
        if (!deps.takePooledSession) return undefined;
        const pooled = deps.takePooledSession(key);
        if (!pooled) return undefined;
        try {
          if (!deps.setPermissionResolver || pooled.permissionMode !== config.acpPermissionMode) {
            throw new Error('pooled session permission policy does not match this turn');
          }
          // A changed API key, proxy, command or MCP server needs a new process.
          const expected = deps.launchFingerprint
            ? await deps.launchFingerprint(config.agent.id, openOptions({ cwd: config.cwd }))
            : undefined;
          if (!expected || pooled.launchFingerprint !== expected) {
            throw new Error('pooled session was launched with a different configuration');
          }
          deps.setPermissionResolver(pooled.id, createAcpPermissionResolver());
          await applyRuntimeOptions(pooled.id);
          return pooled;
        } catch {
          await deps.closeSession(pooled.id, { closeAgentSession: false }).catch(() => {});
          return undefined;
        }
      },
      // Park the session after a clean finish so the next turn with the same
      // (agentId, cwd, externalSessionId) reuses the same live agent process.
      ...(deps.parkPooledSession
        ? { releaseSession: (session2: MindosAcpAgentTurnSession, key: MindosAcpSessionPoolKey) => deps.parkPooledSession!(session2.id, key) }
        : {}),
      ...(config.resumeExternalSessionId ? { externalSessionId: config.resumeExternalSessionId } : {}),
      onSessionReady: (readySession, details) => {
        session.capsuleBinding = laneCapsuleRuntimeBinding({
          kind: 'acp',
          runtimeId: config.agent.id,
          externalSessionId: details.externalSessionId,
          cwd: config.cwd,
        });
        if (details.externalSessionId) session.externalSessionId = details.externalSessionId;
        sink.updateRun({
          archive: { sessionId: details.externalSessionId ?? readySession.id },
          metadata: {
            phase: 'prompt',
            sessionId: readySession.id,
            resumed: details.resumed,
            ...(details.externalSessionId ? { externalSessionId: details.externalSessionId } : {}),
          },
        });
      },
      timeoutMs: turn.timeoutMs,
      hasContent: () => hasContent,
      onVisibleContent: () => { hasContent = true; },
      send: sink.send,
      promptStream: async (sessionId, prompt, onUpdate, options) => {
        await deps.promptStream(sessionId, prompt, onUpdate, options);
      },
      ...(deps.cancelPrompt ? { cancelPrompt: deps.cancelPrompt } : {}),
      closeSession: deps.closeSession,
      ...(config.errorMessage ? { errorMessage: config.errorMessage } : {}),
    });
    return { ...(result.error ? { error: result.error } : {}) };
}

// ─── Native runtimes through their official ACP adapters ───────────────────

type NativeAcpProfile = {
  agentId: string;
  /** Row of agent/permission/runtime-modes.ts that holds this adapter's session modes. */
  permissionRuntime: 'codex-acp' | 'claude-acp';
  effortConfigId: string;
  prompt(options: MindosNativeAgentTurnOptions): string;
};

/** How each native runtime maps onto its ACP adapter. Permission modes live in agent/permission/runtime-modes.ts. */
const NATIVE_ACP_PROFILES: Partial<Record<MindosNativeAgentTurnOptions['runtime']['kind'], NativeAcpProfile>> = {
  codex: {
    agentId: 'codex-acp',
    permissionRuntime: 'codex-acp',
    effortConfigId: 'reasoning_effort',
    prompt: (options) => renderCodexTextWithSkillMarkers(options.prompt, options.selectedSkills),
  },
  claude: {
    agentId: 'claude',
    permissionRuntime: 'claude-acp',
    effortConfigId: 'effort',
    prompt: (options) => withClaudeSkillCommands(options.prompt, options.selectedSkills),
  },
};

/** The session mode a native runtime's ACP adapter runs under for a MindOS level. */
export function nativeAcpModeForMindosMode(
  kind: MindosNativeAgentTurnOptions['runtime']['kind'],
  mode: MindosNativeAgentTurnOptions['permissionMode'],
  agentMode?: MindosNativeAgentTurnOptions['agentMode'],
): string {
  const profile = NATIVE_ACP_PROFILES[kind];
  if (!profile) throw new Error(`Runtime ${kind} has no ACP agent.`);
  return runtimePermissionMode(profile.permissionRuntime, mode, agentMode);
}

const CANCELLED_PERMISSION: MindosRuntimePermissionResult = { decision: 'cancel', cancelled: true, decisionIntent: 'cancel' };

/**
 * Run a native-runtime turn (Codex, or Claude when it needs programmatic
 * approvals) through the runtime's official ACP adapter, while keeping the
 * native product surface: events report the native runtime, the result
 * carries the agent session id (for Codex, the thread id), and permission
 * prompts go to `services.requestRuntimePermission`. Without a permission
 * bridge a prompt is cancelled, never silently approved.
 */
export async function runNativeTurnViaAcp(
  options: MindosNativeAgentTurnOptions,
  deps: AcpRuntimeLaneDeps,
): Promise<MindosNativeAgentTurnResult> {
  const kind = options.runtime.kind;
  const profile = NATIVE_ACP_PROFILES[kind];
  if (!profile) throw new Error(`Runtime ${kind} has no ACP agent.`);
  const permissionMode = options.permissionMode ?? 'ask';
  const configValues: Record<string, string> = {
    ...(options.modelOverride ? { model: options.modelOverride } : {}),
    ...(options.reasoningEffort ? { [profile.effortConfigId]: options.reasoningEffort } : {}),
  };
  const env = kind === 'codex'
    // Codex reads its provider key from the env_key named in its config; the
    // same login-shell fallback the app-server client used applies here.
    ? buildCodexAppServerEnv({ overrideEnv: options.runtimeEnv })
    : options.runtimeEnv;
  const config: AcpRuntimeLaneConfig = {
    agent: { id: profile.agentId, name: options.runtime.name },
    cwd: options.cwd,
    prompt: profile.prompt(options),
    attachments: options.attachments ?? [],
    ...(options.runtime.externalSessionId ? { resumeExternalSessionId: options.runtime.externalSessionId } : {}),
    acpPermissionMode: runtimePermissionMode('acp', permissionMode),
    ...(env ? { envOverlay: env } : {}),
    runtimeOptions: { modeId: nativeAcpModeForMindosMode(kind, permissionMode, options.agentMode), configValues },
    // Agent and transport failures can echo stderr or env contents; redact
    // them before they reach SSE events or the run ledger.
    errorMessage: (error) => `${options.runtime.name} error: ${errorFromRuntimeFailure(error, options.signal, kind).message}`,
  };
  const presentAsNative = (event: MindOSSSEvent): MindOSSSEvent => (
    'runtime' in event && event.runtime === 'acp' ? { ...event, runtime: kind } as MindOSSSEvent : event
  );
  const sink: AcpLaneSink = {
    send: (event) => options.send(presentAsNative(event)),
    requestPermission: async (request, requestOptions) => (options.services?.requestRuntimePermission
      ? options.services.requestRuntimePermission({ ...request, runtime: kind }, requestOptions)
      : CANCELLED_PERMISSION),
    permissionRunId: randomUUID(),
    updateRun: () => {},
  };
  const lane = createAcpRuntimeLane(config, deps);
  const session = await lane.open({} as LaneOpenInput);
  try {
    const result = await runAcpLaneSession(config, deps, session, {
      signal: options.signal ?? new AbortController().signal,
      timeoutMs: options.timeoutMs ?? resolveMindosAgentTimeoutMs(process.env.MINDOS_AGENT_TIMEOUT_MS),
    }, sink);
    return {
      ...(session.externalSessionId ? { externalSessionId: session.externalSessionId } : {}),
      ...(result.error ? { error: errorFromRuntimeFailure(result.error, options.signal, kind) } : {}),
    };
  } finally {
    await lane.close(session, { keepExternalSession: true });
  }
}
