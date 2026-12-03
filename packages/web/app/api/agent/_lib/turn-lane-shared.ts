import type {
  MindosAgentRuntimeSelection,
  MindosRuntimeAttachment,
} from '@geminilight/mindos/agent/runtime';
import type { MindosSelectedSkill } from '@geminilight/mindos/agent';
import type { MindosAgentModeContract } from '@geminilight/mindos/agent/mode';
import type { createMindosAgentPermissionPolicy } from '@geminilight/mindos/agent/mindos-pi/permission';
import type {
  AcpRuntimeOptions,
  AgentPermissionMode,
  NativeRuntimeOptions,
  RuntimeSessionBinding,
  SessionContextSelection,
  SessionWorkDir,
} from '@/lib/types';
import type { AgentTurnRequestContext } from './turn-request';
import type { AgentTurnCapsuleSeed } from './turn-capsule';

export type RuntimeLanePermissionPolicy = ReturnType<typeof createMindosAgentPermissionPolicy>;

export type RuntimeLaneLocalization = { agentTimeout: string };

export type RuntimeLaneBaseInput = {
  externalPrompt: string;
  chatSessionId?: string;
  executionCwd: string;
  permissionPolicy: RuntimeLanePermissionPolicy;
  agentMode: string;
  agentModeContract: MindosAgentModeContract;
  sessionContextMetadata: Record<string, unknown>;
  fileContextMetadata: Record<string, unknown>;
  retrievalMetadata: Record<string, unknown>;
  sessionWorkDir: SessionWorkDir & { path: string };
  sessionContextSelection: SessionContextSelection;
  assistantId?: string;
  runtimeAttachments: MindosRuntimeAttachment[];
  selectedSkills: MindosSelectedSkill[];
  requestSignal: AbortSignal;
  t: RuntimeLaneLocalization;
  capsule: AgentTurnCapsuleSeed;
};

export type NativeRuntimeLaneTurnInput = RuntimeLaneBaseInput & {
  nativePermissionMode: AgentPermissionMode;
  nativeRuntimeOptions: NativeRuntimeOptions;
  nativeRuntimeEnv?: NodeJS.ProcessEnv;
  requestContext: AgentTurnRequestContext;
};

export type AcpRuntimeLaneTurnInput = RuntimeLaneBaseInput & {
  acpRuntimeOptions: AcpRuntimeOptions;
  acpRuntimeEnvOverlay?: Record<string, string | undefined>;
  runtimeBinding?: RuntimeSessionBinding | null;
};

export type RunNativeRuntimeLaneTurnInput = NativeRuntimeLaneTurnInput & {
  nativeRuntime: MindosAgentRuntimeSelection;
};

export type RunAcpRuntimeLaneTurnInput = AcpRuntimeLaneTurnInput & {
  acpAgent: { id: string; name: string };
};

// Client presence and the disconnect grace are shared with the Product Server
// (core agent/runtime/client-presence.ts); re-exported for the Web lanes.
export {
  DEFAULT_AGENT_RUN_CLIENT_DISCONNECT_GRACE_MS,
  armAgentRunClientDisconnectCancel,
  resetAgentRunClientPresenceForTest,
  resolveAgentRunClientDisconnectGraceMs,
  watchAgentRunClient,
} from '@geminilight/mindos/agent/runtime';
