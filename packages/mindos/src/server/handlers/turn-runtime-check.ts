import { compactRuntimeFailureMessage } from '../../agent/runtime/runtime-errors.js';
import type { MindosAgentRuntimeSelection } from '../../agent/runtime/index.js';
import {
  buildNativeRuntimeDescriptor,
  handleAgentRuntimesGet,
  type AgentRuntimeDescriptor,
  type AgentRuntimeDetectionServices,
  type NativeRuntimeDetection,
} from './agent-runtimes.js';
import { peekRuntimeDetection } from './runtime-detection-cache.js';

/**
 * Before a Codex / Claude Code turn starts: is the selected runtime installed,
 * signed in and resolvable to a binary? Shared by both hosts, so an install
 * that lacks the runtime answers "Codex is not installed" (409) instead of a
 * turn that fails halfway. Cache-first: a fresh probe from the runtime picker
 * answers at once; a slow re-probe falls back to the last verified binary.
 */

const NATIVE_AGENT_TURN_HEALTH_GATE_TIMEOUT_MS = 3000;

// ── Last verified binaries (10 min), so a slow probe does not block a turn ──

type NativeRuntimeKind = Extract<AgentRuntimeDescriptor['kind'], 'codex' | 'claude'>;

const NATIVE_RUNTIME_DESCRIPTOR_CACHE_TTL_MS = 10 * 60 * 1000;

type CacheEntry = {
  descriptor: AgentRuntimeDescriptor;
  cachedAt: number;
};

const descriptorCache = new Map<string, CacheEntry>();

function cacheKey(kind: NativeRuntimeKind, id: string): string {
  return `${kind}:${id}`;
}

function isNativeRuntimeDescriptor(value: unknown): value is AgentRuntimeDescriptor & { kind: NativeRuntimeKind } {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<AgentRuntimeDescriptor>;
  return (record.kind === 'codex' || record.kind === 'claude') &&
    typeof record.id === 'string' &&
    !!record.lifecycle &&
    typeof record.lifecycle === 'object' &&
    !!record.compatibility &&
    typeof record.compatibility === 'object';
}

export function rememberAvailableNativeRuntimeDescriptor(
  descriptor: AgentRuntimeDescriptor,
  now = Date.now(),
): void {
  if (!isNativeRuntimeDescriptor(descriptor) || descriptor.status !== 'available') return;
  descriptorCache.set(cacheKey(descriptor.kind, descriptor.id), {
    descriptor,
    cachedAt: now,
  });
}

export function rememberAvailableNativeRuntimeDescriptorsFromPayload(
  payload: unknown,
  now = Date.now(),
): void {
  if (!payload || typeof payload !== 'object') return;
  const record = payload as { runtime?: unknown; runtimes?: unknown };
  if (isNativeRuntimeDescriptor(record.runtime)) {
    rememberAvailableNativeRuntimeDescriptor(record.runtime, now);
  }
  if (Array.isArray(record.runtimes)) {
    for (const runtime of record.runtimes) {
      if (isNativeRuntimeDescriptor(runtime)) {
        rememberAvailableNativeRuntimeDescriptor(runtime, now);
      }
    }
  }
}

export function getCachedAvailableNativeRuntimeDescriptor(
  kind: NativeRuntimeKind,
  id: string,
  now = Date.now(),
): AgentRuntimeDescriptor | null {
  const key = cacheKey(kind, id);
  const entry = descriptorCache.get(key);
  if (!entry) return null;
  if (now - entry.cachedAt > NATIVE_RUNTIME_DESCRIPTOR_CACHE_TTL_MS) {
    descriptorCache.delete(key);
    return null;
  }
  return {
    ...entry.descriptor,
    availability: {
      ...(entry.descriptor.availability ?? {
        checkedAt: new Date(entry.cachedAt).toISOString(),
        sources: ['native-health'],
      }),
      stale: true,
      diagnosticHints: [
        ...(entry.descriptor.availability?.diagnosticHints ?? []),
        'Using the most recent verified local runtime path while MindOS refreshes runtime status.',
      ],
    },
  };
}

export function resetNativeRuntimeDescriptorCacheForTest(): void {
  descriptorCache.clear();
}

export async function resolveAvailableNativeRuntime(
  runtime: MindosAgentRuntimeSelection,
  services: AgentRuntimeDetectionServices,
): Promise<{ runtime: MindosAgentRuntimeSelection; unavailableReason: null } | { runtime: null; unavailableReason: string }> {
  // Cache-first: a fresh probe (picker, Agents panel, previous turn) answers immediately;
  // only a stale or missing entry spawns the health checks again.
  const res = await Promise.race([
    handleAgentRuntimesGet(new URLSearchParams(`runtime=${runtime.kind}`), services),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), NATIVE_AGENT_TURN_HEALTH_GATE_TIMEOUT_MS)),
  ]);
  if (!res) {
    const cachedDescriptor = lastKnownNativeRuntimeDescriptor(runtime, services)
      ?? getCachedAvailableNativeRuntimeDescriptor(runtime.kind, runtime.id);
    const cachedRuntime = runtimeSelectionWithVerifiedBinaryPath(runtime, cachedDescriptor ?? undefined);
    if (cachedRuntime) {
      return {
        runtime: cachedRuntime,
        unavailableReason: null,
      };
    }
    return {
      runtime: null,
      unavailableReason: `${runtime.name} is still being verified. Please retry in a moment.`,
    };
  }
  const body = res.body;
  if (res.status !== 200 || !body || !('runtime' in body)) {
    return {
      runtime: null,
      unavailableReason: `Unable to verify ${runtime.name} before starting the turn.`,
    };
  }
  const descriptor = body.runtime;
  if (descriptor.kind !== runtime.kind || descriptor.id !== runtime.id) {
    return {
      runtime: null,
      unavailableReason: `${runtime.name} is not available.`,
    };
  }
  if (descriptor.status === 'available') {
    rememberAvailableNativeRuntimeDescriptor(descriptor);
    const verifiedRuntime = runtimeSelectionWithVerifiedBinaryPath(runtime, descriptor);
    if (!verifiedRuntime) {
      return {
        runtime: null,
        unavailableReason: `${descriptor.name} is unavailable. MindOS could not resolve a local executable path.`,
      };
    }
    return {
      runtime: verifiedRuntime,
      unavailableReason: null,
    };
  }
  const statusText = descriptor.status === 'signed-out'
    ? 'signed out'
    : descriptor.status === 'missing'
      ? 'not installed'
      : 'unavailable';
  const compactReason = descriptor.availability?.reason
    ? compactRuntimeFailureMessage(descriptor.availability.reason, { runtime: descriptor.kind === 'codex' || descriptor.kind === 'claude' ? descriptor.kind : undefined })
    : '';
  return {
    runtime: null,
    unavailableReason: `${descriptor.name} is ${statusText}.${compactReason ? ` ${compactReason}` : ''}`,
  };
}

/**
 * The most recent core detection for this runtime, expired or not, presented
 * the way the picker saw it (`stale: true`), so a slow re-probe does not turn
 * a runtime the user just used into "still being verified".
 */
function lastKnownNativeRuntimeDescriptor(
  runtime: MindosAgentRuntimeSelection,
  services: AgentRuntimeDetectionServices,
): AgentRuntimeDescriptor | null {
  const entry = peekRuntimeDetection<NativeRuntimeDetection>({ scope: runtime.kind, services, settings: services.readSettings?.() });
  if (!entry || !('binaryPath' in entry.value.agent) || entry.value.agent.status !== 'available') return null;
  const descriptor = buildNativeRuntimeDescriptor(runtime.kind, entry);
  if (descriptor.id !== runtime.id) return null;
  return {
    ...descriptor,
    availability: {
      ...(descriptor.availability ?? { checkedAt: new Date(entry.checkedAt).toISOString(), sources: ['native-health'] }),
      stale: true,
    },
  };
}

function runtimeSelectionWithBinaryPath(
  runtime: MindosAgentRuntimeSelection,
  binaryPath?: string,
): MindosAgentRuntimeSelection {
  return {
    id: runtime.id,
    name: runtime.name,
    kind: runtime.kind,
    ...(binaryPath ? { binaryPath } : {}),
    ...(runtime.externalSessionId ? { externalSessionId: runtime.externalSessionId } : {}),
  };
}

function isNativeRuntimeBinaryPath(binaryPath: string | undefined): binaryPath is string {
  return typeof binaryPath === 'string' && binaryPath.trim().length > 0 && !binaryPath.startsWith('sdk:');
}

function runtimeSelectionWithVerifiedBinaryPath(
  runtime: MindosAgentRuntimeSelection,
  descriptor?: AgentRuntimeDescriptor,
): MindosAgentRuntimeSelection | null {
  const binaryPath = descriptor?.binaryPath;
  if (!isNativeRuntimeBinaryPath(binaryPath)) return null;
  return runtimeSelectionWithBinaryPath(runtime, binaryPath);
}
