import type {
  ObsidianRuntimeCapabilityLedgerEntry,
  ObsidianRuntimeCapabilityLedgerPhase,
} from '@/lib/obsidian-compat/compatibility-preview';
import { getObsidianImportSupport } from '@/lib/obsidian-compat/import-policy';
import {
  surfaceLedgerProjections,
  type ObsidianPluginStatus,
  type SurfaceLedgerProjectionView,
} from './ObsidianPluginHostModel';

export type ObsidianCompatibilityPostureStatus =
  | 'ready'
  | 'limited'
  | 'review'
  | 'native'
  | 'blocked';

export type ObsidianCompatibilityEvidenceStatus =
  | ObsidianCompatibilityPostureStatus
  | 'registered'
  | 'called'
  | 'denied'
  | 'missing';

export type ObsidianCompatibilityEvidenceLayer = 'static' | 'runtime';

export interface ObsidianCompatibilityEvidenceStep {
  layer: ObsidianCompatibilityEvidenceLayer;
  label: string;
  status: ObsidianCompatibilityEvidenceStatus;
  statusLabel: string;
  summary: string;
}

export interface ObsidianCompatibilityPosture {
  status: ObsidianCompatibilityPostureStatus;
  label: string;
  summary: string;
  nextStep: string;
  evidence: ObsidianCompatibilityEvidenceStep[];
}

export function compatibilityPosture(plugin: ObsidianPluginStatus): ObsidianCompatibilityPosture {
  const support = getObsidianImportSupport(plugin);
  const surfaces = surfaceLedgerProjections(plugin);
  const mergedLedgerCounts = countLedgerPhases(plugin.capabilityLedger ?? plugin.runtime.capabilityLedger ?? []);
  const runtimeCounts = runtimeEvidenceCounts(plugin);
  const blockedReasons = [
    ...plugin.compatibility.blockers,
    ...(plugin.capabilityGate?.blockedReasons ?? []),
    support.kind === 'blocked' ? support.reason : '',
  ].filter(Boolean);
  const deniedEvidence = mergedLedgerCounts.denied + runtimeCounts.denied;
  const hasBlocked = blockedReasons.length > 0
    || plugin.capabilityGate?.blocked === true
    || deniedEvidence > 0
    || mergedLedgerCounts.blocked > 0
    || runtimeCounts.blocked > 0
    || surfaces.some((surface) => surface.projection.status === 'blocked' || surface.projection.status === 'denied');
  const nativeSurfaceCount = surfaces.filter((surface) => surface.projection.status === 'native-gated').length;
  const hasNativeEvidence = nativeSurfaceCount > 0;
  const needsReview = support.kind === 'review'
    || (plugin.capabilityGate?.requiresConfirmation === true && plugin.capabilityGate.confirmed !== true);
  const hasLimitedStaticSurface = (plugin.surfaceSummary ?? []).some((summary) => (
    summary.supportSummary.limited > 0
    || summary.supportSummary['snapshot-only'] > 0
    || summary.supportSummary['catalog-only'] > 0
    || summary.supportSummary['request-only'] > 0
  ));
  const hasRuntimeEvidence = runtimeCounts.registered > 0 || runtimeCounts.called > 0;

  const evidence = [
    staticEvidenceStep(plugin, support.kind, surfaces, mergedLedgerCounts, hasLimitedStaticSurface, blockedReasons),
    runtimeEvidenceStep(runtimeCounts, mergedLedgerCounts),
  ];

  if (hasBlocked) {
    return {
      status: 'blocked',
      label: 'Blocked',
      summary: blockedReasons[0] ?? (deniedEvidence > 0 ? 'Runtime policy denial evidence is present.' : 'A blocked capability is present.'),
      nextStep: deniedEvidence > 0
        ? 'Review denied runtime policy events before broadening this plugin capability.'
        : 'Resolve blocked APIs or capability gates before enabling this plugin.',
      evidence,
    };
  }

  if (hasNativeEvidence && !hasRuntimeEvidence) {
    return {
      status: 'native',
      label: 'Native route',
      summary: `${nativeSurfaceCount} detected surface${nativeSurfaceCount === 1 ? '' : 's'} stay behind a MindOS-native adapter gate.`,
      nextStep: 'Use or build the MindOS-native adapter before treating the community package as runnable.',
      evidence,
    };
  }

  if (needsReview) {
    return {
      status: 'review',
      label: 'Needs review',
      summary: support.kind === 'review' ? support.reason : 'Capability confirmation is required before this plugin can be enabled.',
      nextStep: 'Review the requested capabilities, then load the plugin.',
      evidence,
    };
  }

  if (
    hasRuntimeEvidence
    || hasLimitedStaticSurface
    || support.kind === 'limited'
    || hasNativeEvidence
  ) {
    return {
      status: 'limited',
      label: 'Limited',
      summary: hasRuntimeEvidence
        ? 'The plugin has registered or called APIs; some of its surfaces are limited in MindOS.'
        : 'Static analysis found limited or native-gated surfaces.',
      nextStep: 'Try the commands you rely on; limited surfaces may behave differently than in Obsidian.',
      evidence,
    };
  }

  return {
    status: 'ready',
    label: 'Ready',
    summary: 'Static analysis found no blockers.',
    nextStep: 'Load the plugin to use its commands and views.',
    evidence,
  };
}

export function compatibilityEvidenceStatusClass(status: ObsidianCompatibilityEvidenceStatus): string {
  if (status === 'ready') {
    return 'border-success/30 bg-[color-mix(in_srgb,var(--success)_12%,transparent)] text-success';
  }
  if (status === 'blocked' || status === 'denied') {
    return 'border-error/30 bg-[color-mix(in_srgb,var(--error)_12%,transparent)] text-error';
  }
  if (status === 'limited' || status === 'review' || status === 'registered' || status === 'called') {
    return 'border-[var(--amber)]/25 bg-[var(--amber-subtle)] text-[var(--amber-text)]';
  }
  if (status === 'native') return 'border-border bg-background text-foreground';
  return 'border-border bg-background text-muted-foreground';
}

export function compatibilityPostureStatusClass(status: ObsidianCompatibilityPostureStatus): string {
  return compatibilityEvidenceStatusClass(status);
}

function countLedgerPhases(
  entries: ObsidianRuntimeCapabilityLedgerEntry[],
): Record<ObsidianRuntimeCapabilityLedgerPhase, number> {
  return entries.reduce<Record<ObsidianRuntimeCapabilityLedgerPhase, number>>((summary, entry) => {
    summary[entry.phase] += 1;
    return summary;
  }, { predicted: 0, registered: 0, called: 0, denied: 0, blocked: 0 });
}

function runtimeEvidenceCounts(plugin: ObsidianPluginStatus): Record<ObsidianRuntimeCapabilityLedgerPhase, number> {
  const current = countLedgerPhases(plugin.runtime.capabilityLedger ?? []);
  const history = plugin.capabilityLedgerHistory?.summary ?? { predicted: 0, registered: 0, called: 0, denied: 0, blocked: 0 };
  return {
    predicted: current.predicted + history.predicted,
    registered: current.registered + history.registered,
    called: current.called + history.called,
    denied: current.denied + history.denied,
    blocked: current.blocked + history.blocked,
  };
}

function staticEvidenceStep(
  plugin: ObsidianPluginStatus,
  supportKind: ReturnType<typeof getObsidianImportSupport>['kind'],
  surfaces: SurfaceLedgerProjectionView[],
  ledgerCounts: Record<ObsidianRuntimeCapabilityLedgerPhase, number>,
  hasLimitedStaticSurface: boolean,
  blockedReasons: string[],
): ObsidianCompatibilityEvidenceStep {
  const detectedApis = plugin.coverage?.length ?? surfaces.reduce((total, surface) => total + surface.apiCount, 0);
  const nativeSurfaces = surfaces.filter((surface) => surface.projection.status === 'native-gated').length;
  let status: ObsidianCompatibilityEvidenceStatus = 'ready';
  let summary = detectedApis > 0
    ? `${detectedApis} static API surface${detectedApis === 1 ? '' : 's'} mapped before runtime.`
    : 'No static Obsidian API surface was detected.';

  if (blockedReasons.length > 0 || ledgerCounts.blocked > 0 || surfaces.some((surface) => surface.projection.status === 'blocked')) {
    status = 'blocked';
    summary = blockedReasons[0] ?? `${ledgerCounts.blocked} blocked static/runtime ledger item${ledgerCounts.blocked === 1 ? '' : 's'} found.`;
  } else if (ledgerCounts.denied > 0 || surfaces.some((surface) => surface.projection.status === 'denied')) {
    status = 'denied';
    summary = `${ledgerCounts.denied} runtime policy denial${ledgerCounts.denied === 1 ? '' : 's'} found.`;
  } else if (nativeSurfaces > 0) {
    status = 'native';
    summary = `${nativeSurfaces} surface${nativeSurfaces === 1 ? '' : 's'} need a MindOS-native adapter gate.`;
  } else if (supportKind === 'review') {
    status = 'review';
    summary = 'Static policy requires explicit capability review.';
  } else if (supportKind === 'limited' || hasLimitedStaticSurface) {
    status = 'limited';
    summary = 'Static analysis found limited, preview-only, catalog-only, or request-only surfaces.';
  }

  return {
    layer: 'static',
    label: 'Static',
    status,
    statusLabel: compatibilityEvidenceStatusLabel(status),
    summary,
  };
}

function runtimeEvidenceStep(
  runtimeCounts: Record<ObsidianRuntimeCapabilityLedgerPhase, number>,
  mergedLedgerCounts: Record<ObsidianRuntimeCapabilityLedgerPhase, number>,
): ObsidianCompatibilityEvidenceStep {
  let status: ObsidianCompatibilityEvidenceStatus = 'missing';
  let summary = mergedLedgerCounts.predicted > 0
    ? `${mergedLedgerCounts.predicted} predicted ledger item${mergedLedgerCounts.predicted === 1 ? '' : 's'}; no actual runtime event yet.`
    : 'No runtime ledger evidence has been recorded yet.';

  if (runtimeCounts.blocked > 0) {
    status = 'blocked';
    summary = `${runtimeCounts.blocked} blocked runtime event${runtimeCounts.blocked === 1 ? '' : 's'} recorded.`;
  } else if (runtimeCounts.denied > 0) {
    status = 'denied';
    summary = `${runtimeCounts.denied} runtime policy denial${runtimeCounts.denied === 1 ? '' : 's'} recorded.`;
  } else if (runtimeCounts.called > 0) {
    status = 'called';
    summary = `${runtimeCounts.called} called event${runtimeCounts.called === 1 ? '' : 's'} recorded.`;
  } else if (runtimeCounts.registered > 0) {
    status = 'registered';
    summary = `${runtimeCounts.registered} registered event${runtimeCounts.registered === 1 ? '' : 's'} recorded.`;
  }

  return {
    layer: 'runtime',
    label: 'Runtime',
    status,
    statusLabel: compatibilityEvidenceStatusLabel(status),
    summary,
  };
}

function compatibilityEvidenceStatusLabel(status: ObsidianCompatibilityEvidenceStatus): string {
  if (status === 'ready') return 'ready';
  if (status === 'limited') return 'limited';
  if (status === 'review') return 'review';
  if (status === 'native') return 'native';
  if (status === 'blocked') return 'blocked';
  if (status === 'registered') return 'registered';
  if (status === 'called') return 'called';
  if (status === 'denied') return 'denied';
  return 'missing';
}
