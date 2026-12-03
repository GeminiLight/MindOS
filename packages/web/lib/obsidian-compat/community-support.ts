import type { CompatibilityLevel, PluginCompatibilityReport } from './compatibility-report';

export type ObsidianCommunitySurfacePreviewId =
  | 'commands'
  | 'settings'
  | 'entries'
  | 'views'
  | 'document'
  | 'styles'
  | 'editor'
  | 'vault'
  | 'network'
  | 'secret';
export type ObsidianCommunitySurfacePreviewState = 'mounted' | 'limited' | 'catalog' | 'blocked';

export interface ObsidianCommunitySurfacePreview {
  id: ObsidianCommunitySurfacePreviewId;
  state: ObsidianCommunitySurfacePreviewState;
  count: number;
}

export interface ObsidianCommunitySupportInput {
  compatibility: {
    level: CompatibilityLevel;
    report: PluginCompatibilityReport;
  };
  installable: boolean;
  installBlockedReasons?: string[];
  stylesCss: boolean;
}

interface CommunitySurfacePreviewDefinition {
  id: ObsidianCommunitySurfacePreviewId;
  state: ObsidianCommunitySurfacePreviewState;
  apiNames?: string[];
  countFrom?: (apiNames: Set<string>, input: ObsidianCommunitySupportInput) => number;
}

const COMMUNITY_SURFACE_PREVIEW_DEFINITIONS: CommunitySurfacePreviewDefinition[] = [
  {
    id: 'commands',
    state: 'mounted',
    apiNames: ['addCommand', 'removeCommand'],
  },
  {
    id: 'settings',
    state: 'mounted',
    apiNames: ['PluginSettingTab', 'Setting', 'addSettingTab', 'Plugin.getSettingDefinitions'],
  },
  {
    id: 'entries',
    state: 'mounted',
    apiNames: [
      'addRibbonIcon',
      'addStatusBarItem',
      'Notice',
      'Modal',
      'Menu',
      'MenuItem',
      'SuggestModal',
      'FuzzySuggestModal',
    ],
  },
  {
    id: 'views',
    state: 'limited',
    apiNames: [
      'registerView',
      'registerExtensions',
      'ItemView',
      'WorkspaceLeaf',
      'Workspace.getLeaf',
      'Workspace.getLeavesOfType',
    ],
  },
  {
    id: 'document',
    state: 'limited',
    apiNames: [
      'registerMarkdownPostProcessor',
      'registerMarkdownCodeBlockProcessor',
      'MarkdownRenderer',
      'MarkdownView',
      'MarkdownRenderChild',
    ],
  },
  {
    id: 'styles',
    state: 'mounted',
    countFrom: (_apiNames, input) => input.stylesCss ? 1 : 0,
  },
  {
    id: 'editor',
    state: 'catalog',
    apiNames: ['registerEditorExtension'],
  },
  {
    id: 'vault',
    state: 'mounted',
    countFrom: countVaultLikeApis,
  },
  {
    id: 'network',
    state: 'limited',
    apiNames: ['request', 'requestUrl'],
  },
  {
    id: 'secret',
    state: 'limited',
    apiNames: ['SecretStorage'],
  },
];

export function buildObsidianCommunitySurfacePreview(
  input: ObsidianCommunitySupportInput,
): ObsidianCommunitySurfacePreview[] {
  const apiNames = collectApiNames(input.compatibility.report);
  const nativeBlocked = Boolean(nativeRuntimeReason(input));
  const blocked = (!input.installable || input.compatibility.level === 'blocked') && !nativeBlocked;

  return COMMUNITY_SURFACE_PREVIEW_DEFINITIONS
    .map((definition) => {
      const count = definition.countFrom
        ? definition.countFrom(apiNames, input)
        : countMatchingApis(apiNames, definition.apiNames ?? []);
      if (count <= 0) return null;
      return {
        id: definition.id,
        state: blocked ? 'blocked' as const : definition.state,
        count,
      };
    })
    .filter((prediction): prediction is ObsidianCommunitySurfacePreview => prediction !== null);
}

function nativeRuntimeReason(input: ObsidianCommunitySupportInput): string | null {
  const installBlockedReasons = input.installBlockedReasons ?? [];
  const unsupportedNativeModules = new Set(
    input.compatibility.report.unsupportedModules.filter((moduleName) => input.compatibility.report.nodeModules.includes(moduleName)),
  );
  const nativeBlockReasons = installBlockedReasons.filter((reason) => {
    const match = reason.match(/^Requires unsupported runtime module: (.+)$/);
    return Boolean(match?.[1] && unsupportedNativeModules.has(match[1]));
  });

  if (nativeBlockReasons.length === 0) return null;
  if (nativeBlockReasons.length !== installBlockedReasons.length) return null;

  const modules = Array.from(unsupportedNativeModules).slice(0, 4).join(', ');
  return `Requires native Desktop capabilities that are not yet exposed to community plugins: ${modules}.`;
}

function collectApiNames(report: PluginCompatibilityReport): Set<string> {
  return new Set([
    ...report.obsidianApis,
    ...report.supportedApis,
    ...report.partialApis,
    ...(report.unsupportedApis ?? []),
  ]);
}

function countMatchingApis(apiNames: Set<string>, names: string[]): number {
  return names.filter((name) => apiNames.has(name)).length;
}

function countVaultLikeApis(apiNames: Set<string>): number {
  let count = 0;
  for (const name of apiNames) {
    if (
      name === 'loadData'
      || name === 'saveData'
      || name === 'TFile'
      || name === 'TFolder'
      || name === 'TAbstractFile'
      || name.startsWith('Vault.')
      || name.startsWith('FileManager.')
      || name.startsWith('MetadataCache.')
    ) {
      count += 1;
    }
  }
  return count;
}
