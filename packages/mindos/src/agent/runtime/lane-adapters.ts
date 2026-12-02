import path from 'node:path';
import {
  runMindosPiAgentTurnSession,
  type MindosPiAgentRuntime,
  type MindosPiAgentTurnSessionOptions,
  type MindosPiAgentTurnSessionResult,
} from '../mindos-pi/session.js';
import { runMindosNativeAgentTurn } from './run.js';
import type {
  MindosNativeAgentTurnOptions,
  MindosNativeAgentTurnResult,
  MindosNativeAgentTurnServices,
  MindosRuntimePermissionOption,
  MindosRuntimePermissionResult,
} from './run-lane-shared.js';
import {
  laneCapsuleRuntimeBinding,
  type LaneOpenInput,
  type LaneRunResult,
  type LaneSession,
  type LaneSink,
  type LaneTurnRequest,
  type RuntimeLane,
  type RuntimeLaneKind,
} from './lane-runner.js';

/**
 * The four lane adapters over the EXISTING core protocol functions
 * (spec-runtime-lane-contract 方案 1): zero protocol logic is rewritten here —
 * each factory only assembles `runMindosNativeAgentTurn` / `runMindosAcpAgentTurn`
 * / `runMindosPiAgentTurnSession` into the `RuntimeLane` contract.
 *
 * Every runner function is an injectable dep whose default binds the LEAF
 * module. Host tests mock the package barrels (see lane-runner.ts header and
 * wiki/known-pitfalls/02); hosts must pass the barrel-imported references so
 * their mocks keep intercepting. The defaults exist for hosts that do not
 * mock (standalone Product Server).
 */

export * from './acp-lane-adapter.js';

// ─── Shared helpers ─────────────────────────────────────────────────────────

export function formatMindosPiExtensionLoadStatus(
  errors: Array<{ path: string; error: string }> | undefined,
): string | null {
  if (!errors?.length) return null;
  const names = [...new Set(errors.map((entry) => path.basename(entry.path || 'extension')).filter(Boolean))].slice(0, 5);
  const hasWebAccessError = errors.some((entry) => entry.path.includes('pi-web-access'));
  const suffix = hasWebAccessError
    ? ' pi-web-access is unavailable or incomplete, so web_search/fetch_content may be unavailable.'
    : ' Some extension tools may be unavailable.';
  return `MindOS detected ${errors.length} extension issue${errors.length === 1 ? '' : 's'}${names.length ? ` (${names.join(', ')})` : ''}.${suffix}`;
}

// ─── Native lane (codex / claude) ──────────────────────────────────────────

export type NativeRuntimeLaneConfig = Omit<
  MindosNativeAgentTurnOptions,
  'signal' | 'send' | 'timeoutMs' | 'services'
> & {
  services?: MindosNativeAgentTurnServices;
  /**
   * Claude CLI shim factory. Called at run time with the caller-generated
   * bridge run id so the embedded MCP source posts permission decisions to
   * the right run (the shim path bypasses the in-process bridge).
   */
  createClaudePermissionPrompt?: (context: { permissionRunId: string }) => MindosNativeAgentTurnServices['createClaudePermissionPrompt'];
};

export type NativeRuntimeLaneDeps = {
  /** Defaults to the leaf `./run.js`; hosts pass the barrel-imported reference. */
  runTurn?(options: MindosNativeAgentTurnOptions): Promise<MindosNativeAgentTurnResult>;
  /**
   * ACP session services, handed to the turn as `services.acp`: Codex runs
   * through the official codex-acp adapter (see `runNativeTurnViaAcp`).
   */
  acp?: MindosNativeAgentTurnServices['acp'];
};

export function createNativeRuntimeLane(
  config: NativeRuntimeLaneConfig,
  deps: NativeRuntimeLaneDeps = {},
): RuntimeLane {
  const runTurn = deps.runTurn ?? runMindosNativeAgentTurn;
  const kind: RuntimeLaneKind = config.runtime.kind;

  return {
    kind,
    async open(_input: LaneOpenInput): Promise<LaneSession> {
      return {
        kind,
        runtimeId: config.runtime.id,
        cwd: config.cwd,
        metadata: { runtimeKind: config.runtime.kind },
      };
    },
    async run(session: LaneSession, turn: LaneTurnRequest, sink: LaneSink): Promise<LaneRunResult> {
      const { createClaudePermissionPrompt, ...turnConfig } = config;
      const promptFactory = kind === 'claude' && createClaudePermissionPrompt
        ? createClaudePermissionPrompt({ permissionRunId: sink.permissionRunId })
        : undefined;
      const result = await runTurn({
        ...turnConfig,
        timeoutMs: turn.timeoutMs,
        signal: turn.signal,
        send: sink.send,
        services: {
          ...(config.services ?? {}),
          ...(deps.acp ? { acp: deps.acp } : {}),
          ...(promptFactory ? { createClaudePermissionPrompt: promptFactory } : {}),
          requestRuntimePermission: (request, options) => sink.requestPermission(request, options),
          requestUserQuestion: (request, options) => sink.askUser(request, options),
        },
      });
      if (result.externalSessionId) {
        session.externalSessionId = result.externalSessionId;
        session.archive = { sessionId: result.externalSessionId };
        session.metadata = { ...session.metadata, externalSessionId: result.externalSessionId };
        session.capsuleBinding = laneCapsuleRuntimeBinding({
          kind,
          runtimeId: config.runtime.id,
          externalSessionId: result.externalSessionId,
          cwd: config.cwd,
        });
      }
      return {
        ...(result.externalSessionId ? { externalSessionId: result.externalSessionId } : {}),
        ...(result.error ? { error: result.error } : {}),
      };
    },
    async interrupt(_session: LaneSession): Promise<void> {
      // The caller-owned abort signal (cancel handler / disconnect grace)
      // already terminates native runtime processes; nothing extra to do.
    },
    async close(_session: LaneSession, _opts: { keepExternalSession: boolean }): Promise<void> {
      // Native runtimes are turn-scoped inside runMindosNativeAgentTurn.
    },
  };
}

// ─── Embedded Pi lane (mindos) ──────────────────────────────────────────────

export type MindosPiRuntimeLaneConfig = {
  /** The pre-created runtime; the host creates it before the SSE shell so init failures stay JSON. */
  runtime: MindosPiAgentRuntime;
  /**
   * The turn prompt to run. Hosts pass the runtime's post-compaction
   * `turnPrompt`; defaults to `runtime.turnPrompt` when omitted.
   */
  prompt?: string;
  cwd: string;
  stepLimit: number;
  thinkingLevel: string;

};

export type MindosPiRuntimeLaneDeps = {
  /** Defaults to the leaf `../mindos-pi/session.js`; hosts pass the barrel reference. */
  runPiSession?(options: MindosPiAgentTurnSessionOptions): Promise<MindosPiAgentTurnSessionResult>;
  recordToolExecution?(): void;
  recordTokens?(inputTokens: number, outputTokens: number): void;
  onStep?(step: number, maxSteps: number): void;
};

export function createMindosPiRuntimeLane(
  config: MindosPiRuntimeLaneConfig,
  deps: MindosPiRuntimeLaneDeps = {},
): RuntimeLane {
  const runPiSession = deps.runPiSession ?? runMindosPiAgentTurnSession;

  return {
    kind: 'mindos',
    async open(_input: LaneOpenInput): Promise<LaneSession> {
      const runtime = config.runtime;
      const runtimeSession = runtime.runtimeSession;
      const embeddedRuntimeBinding = runtimeSession
        ? laneCapsuleRuntimeBinding({
          kind: 'mindos',
          runtimeId: 'mindos',
          externalSessionId: runtimeSession.externalSessionId,
          cwd: config.cwd,
        })
        : undefined;
      return {
        kind: 'mindos',
        runtimeId: 'mindos',
        cwd: config.cwd,
        ...(runtimeSession ? { externalSessionId: runtimeSession.externalSessionId } : {}),
        ...(embeddedRuntimeBinding ? { capsuleBinding: embeddedRuntimeBinding } : {}),
        capsulePatch: {
          model: runtime.modelName,
          thinkingEffort: config.thinkingLevel,
          ...(embeddedRuntimeBinding ? { runtimeBinding: embeddedRuntimeBinding } : {}),
        },
        ...(runtimeSession ? {
          archive: {
            sessionId: runtimeSession.externalSessionId,
            path: runtimeSession.sessionFile,
          },
          metadata: {
            externalSessionId: runtimeSession.externalSessionId,
            runtimeSessionDir: runtimeSession.sessionDir,
            runtimeSessionResumed: runtimeSession.resumed,
          },
        } : {}),
        ...(runtime.agentRunContextResource ? { agentRunContextResource: runtime.agentRunContextResource } : {}),
        handle: runtime,
      };
    },
    async run(session: LaneSession, turn: LaneTurnRequest, sink: LaneSink): Promise<LaneRunResult> {
      const runtime = session.handle as MindosPiAgentRuntime;
      const runtimeSession = runtime.runtimeSession;
      const turnPrompt = config.prompt ?? runtime.turnPrompt;

      if (runtimeSession) {
        sink.send({
          type: 'runtime_binding',
          runtime: 'mindos',
          externalSessionId: runtimeSession.externalSessionId,
          cwd: config.cwd,
        });
      }
      if (runtime.contextUsage) {
        sink.send(runtime.contextUsage);
        if (runtime.contextUsage.action !== 'none' && runtime.contextUsage.message) {
          sink.send({
            type: 'status',
            runtime: 'mindos',
            visible: true,
            message: runtime.contextUsage.message,
          });
        }
      }
      const extensionLoadStatus = formatMindosPiExtensionLoadStatus(runtime.extensionLoadErrors);
      if (extensionLoadStatus) {
        sink.send({
          type: 'status',
          runtime: 'mindos',
          visible: true,
          message: extensionLoadStatus,
        });
      }

      const piSession = runtime.session;
      const sessionResult = await runPiSession({
        session: {
          subscribe: (callback) => piSession.subscribe(callback),
          prompt: async (prompt, options) => { await piSession.prompt(prompt, options); },
          steer: (message) => piSession.steer(message),
          abort: () => piSession.abort(),
        },
        prompt: turnPrompt,
        ...(runtime.lastUserImages ? { promptOptions: { images: runtime.lastUserImages } } : {}),
        stepLimit: config.stepLimit,
        timeoutMs: turn.timeoutMs,
        signal: turn.signal,
        provider: runtime.provider,
        baseUrl: runtime.baseUrl,
        send: sink.send,
        ...(deps.recordToolExecution ? { onToolExecution: () => deps.recordToolExecution!() } : {}),
        ...(deps.recordTokens ? { onTokens: (inputTokens: number, outputTokens: number) => deps.recordTokens!(inputTokens, outputTokens) } : {}),
        ...(deps.onStep ? { onStep: deps.onStep } : {}),
      });

      if (sessionResult.status === 'error') {
        // The session already sent the SSE error frame (and no `done`): the
        // caller records the failure without re-throwing.
        return { error: new Error(sessionResult.message ?? 'MindOS agent turn failed.') };
      }
      return {};
    },
    async interrupt(session: LaneSession): Promise<void> {
      const runtime = session.handle as MindosPiAgentRuntime | undefined;
      await runtime?.session.abort();
    },
    async close(session: LaneSession, _opts: { keepExternalSession: boolean }): Promise<void> {
      // The pi AgentSession is turn-scoped here: release its listeners and
      // agent connection so a long-lived host does not accumulate them.
      const runtime = session.handle as MindosPiAgentRuntime | undefined;
      runtime?.session.dispose?.();
    },
  };
}
