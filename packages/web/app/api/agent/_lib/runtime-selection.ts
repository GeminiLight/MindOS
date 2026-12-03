import type {
  AgentRuntimeIdentity,
  RuntimeSessionBinding,
} from '@/lib/types';
import { readSettings } from '@/lib/settings';
import {
  checkNativeRuntimeHealth,
  detectLocalAcpAgents,
  resolveCommandPath,
  resolveCommandPathCandidates,
} from '@/lib/acp/detect-local';
import {
  resolveAvailableNativeRuntime as resolveAvailableNativeRuntimeInCore,
  type AgentRuntimeDetectionServices,
  type AgentRuntimesServices,
} from '@geminilight/mindos/server';
import type { MindosAgentRuntimeSelection } from '@geminilight/mindos/agent/runtime';


/**
 * The detectors wrap the product defaults through `@/lib/acp/detect-local`
 * (the seam the API tests mock); `detectionIdentity` keeps this caller in the
 * same detection-cache bucket as the route table, so a turn reuses the probe
 * the runtime picker or the Agents panel already paid for.
 */
export function createAgentRuntimesServices(): AgentRuntimeDetectionServices {
  return {
    detectionIdentity: 'web-host',
    readSettings: readSettings as AgentRuntimesServices['readSettings'],
    detectLocalAcpAgents: detectLocalAcpAgents as AgentRuntimesServices['detectLocalAcpAgents'],
    resolveRuntimeCommand: resolveCommandPath as AgentRuntimesServices['resolveRuntimeCommand'],
    resolveRuntimeCommandCandidates: resolveCommandPathCandidates as AgentRuntimesServices['resolveRuntimeCommandCandidates'],
    checkNativeRuntimeHealth: checkNativeRuntimeHealth as AgentRuntimesServices['checkNativeRuntimeHealth'],
  };
}

export function acpAgentFromRuntime(runtime: unknown): { id: string; name: string } | null {
  if (!runtime || typeof runtime !== 'object') return null;
  const record = runtime as Partial<AgentRuntimeIdentity>;
  if (record.kind !== 'acp' || typeof record.id !== 'string' || typeof record.name !== 'string') return null;
  return { id: record.id, name: record.name };
}

export function acpAgentFromLegacySelection(agent: unknown): { id: string; name: string } | null {
  if (!agent || typeof agent !== 'object') return null;
  const record = agent as { id?: unknown; name?: unknown };
  if (typeof record.id !== 'string' || typeof record.name !== 'string') return null;
  return { id: record.id, name: record.name };
}

export function nativeAgentRuntimeFromSelection(runtime: unknown, binding?: unknown): MindosAgentRuntimeSelection | null {
  if (!runtime || typeof runtime !== 'object') return null;
  const record = runtime as Partial<AgentRuntimeIdentity>;
  if (record.kind !== 'codex' && record.kind !== 'claude') return null;
  if (typeof record.id !== 'string' || typeof record.name !== 'string') return null;
  const bindingResume = runtimeBindingResumeState(record, binding);
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    ...(bindingResume.externalSessionId ? { externalSessionId: bindingResume.externalSessionId } : {}),
  };
}

export function validateRuntimeBindingMatchesSelection(runtime: unknown, binding: unknown): string | null {
  if (binding === undefined || binding === null) return null;
  if (!runtime || typeof runtime !== 'object') {
    return 'runtimeBinding requires selectedRuntime';
  }
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) {
    return 'runtimeBinding must be an object';
  }

  const runtimeRecord = runtime as Partial<AgentRuntimeIdentity>;
  const bindingRecord = binding as Partial<RuntimeSessionBinding>;
  if (runtimeRecord.kind !== 'mindos' && runtimeRecord.kind !== 'codex' && runtimeRecord.kind !== 'claude' && runtimeRecord.kind !== 'acp') {
    return 'runtimeBinding requires a valid selectedRuntime';
  }
  if (typeof runtimeRecord.id !== 'string' || runtimeRecord.id.length === 0) {
    return 'runtimeBinding requires selectedRuntime.id';
  }
  if (bindingRecord.runtime !== runtimeRecord.kind || bindingRecord.runtimeId !== runtimeRecord.id) {
    return 'runtimeBinding must match selectedRuntime';
  }
  if (runtimeRecord.kind === 'mindos' && bindingRecord.kind !== 'mindos-pi-session') {
    return 'runtimeBinding.kind must be mindos-pi-session for MindOS';
  }
  if (runtimeRecord.kind === 'codex' && bindingRecord.kind !== 'codex-thread') {
    return 'runtimeBinding.kind must be codex-thread for Codex';
  }
  if (runtimeRecord.kind === 'claude' && bindingRecord.kind !== 'claude-session') {
    return 'runtimeBinding.kind must be claude-session for Claude Code';
  }
  if (runtimeRecord.kind === 'acp' && bindingRecord.kind !== 'acp-session') {
    return 'runtimeBinding.kind must be acp-session for ACP';
  }
  return null;
}

export function isMindosRuntimeSelection(runtime: unknown): boolean {
  if (!runtime || typeof runtime !== 'object') return false;
  const record = runtime as Partial<AgentRuntimeIdentity>;
  return record.kind === 'mindos';
}

/** The runtime check before a native turn; shared with the Product Server (core handlers/turn-runtime-check.ts). */
export function resolveAvailableNativeRuntime(runtime: MindosAgentRuntimeSelection) {
  return resolveAvailableNativeRuntimeInCore(runtime, createAgentRuntimesServices());
}

function runtimeBindingResumeState(
  runtime: Partial<AgentRuntimeIdentity>,
  binding: unknown,
): { matched: boolean; externalSessionId: string | null } {
  if (!binding || typeof binding !== 'object') return { matched: false, externalSessionId: null };
  const record = binding as Partial<RuntimeSessionBinding>;
  if (record.runtime !== runtime.kind || record.runtimeId !== runtime.id) return { matched: false, externalSessionId: null };
  if (runtime.kind === 'codex' && record.kind !== 'codex-thread') return { matched: false, externalSessionId: null };
  if (runtime.kind === 'claude' && record.kind !== 'claude-session') return { matched: false, externalSessionId: null };
  if (record.status && record.status !== 'active') return { matched: true, externalSessionId: null };
  return {
    matched: true,
    externalSessionId: typeof record.externalSessionId === 'string' && record.externalSessionId.trim()
      ? record.externalSessionId
      : null,
  };
}
