/**
 * Build the Obsidian migration check-up report.
 *
 * Read-only by design: it inventories what a vault uses — which plugins are
 * installed, which dialects actually appear in the notes and how often — and
 * says, per item, what MindOS does with it today. Nothing is converted. A user
 * should be able to read the report, keep using Obsidian on the same vault, and
 * lose nothing.
 *
 * Priorities come from *this* vault's usage, not from global download counts:
 * someone who never wrote a Kanban board does not need Kanban support.
 */

import {
  countDialects,
  OBSIDIAN_DIALECT_BY_ID,
  OBSIDIAN_DIALECTS,
  type DialectId,
  type DialectMode,
  type DialectStatus,
} from './dialects.js';

export type PluginMode = DialectMode | 'unknown';
export type PluginStatus = DialectStatus | 'unknown';

/**
 * How MindOS routes well-known plugins. Anything not listed is reported as
 * `unknown` rather than guessed at.
 */
const KNOWN_PLUGINS: Readonly<Record<string, { mode: DialectMode; status: DialectStatus }>> = {
  // Data dialects MindOS can interpret natively.
  dataview: { mode: 'native', status: 'readable' },
  'obsidian-tasks-plugin': { mode: 'native', status: 'readable' },
  'obsidian-admonition': { mode: 'native', status: 'readable' },
  // Covered by a built-in MindOS capability.
  'obsidian-git': { mode: 'native', status: 'supported' },
  'recent-files-obsidian': { mode: 'native', status: 'supported' },
  omnisearch: { mode: 'native', status: 'supported' },
  // Open file formats MindOS can render without the plugin.
  'obsidian-kanban': { mode: 'format', status: 'readable' },
  'obsidian-excalidraw-plugin': { mode: 'format', status: 'not-yet' },
  // Need the plugin's own logic: run it in real Obsidian.
  'templater-obsidian': { mode: 'bridge', status: 'not-yet' },
  quickadd: { mode: 'bridge', status: 'not-yet' },
  'obsidian-linter': { mode: 'bridge', status: 'not-yet' },
  'periodic-notes': { mode: 'bridge', status: 'not-yet' },
  // Plugin UI or editor behaviour: stays in Obsidian.
  'table-editor-obsidian': { mode: 'obsidian', status: 'obsidian-only' },
  'obsidian-outliner': { mode: 'obsidian', status: 'obsidian-only' },
  calendar: { mode: 'obsidian', status: 'obsidian-only' },
  'obsidian-style-settings': { mode: 'obsidian', status: 'obsidian-only' },
  'obsidian-icon-folder': { mode: 'obsidian', status: 'obsidian-only' },
  'editing-toolbar': { mode: 'obsidian', status: 'obsidian-only' },
  'obsidian-latex-suite': { mode: 'obsidian', status: 'obsidian-only' },
};

export type ObsidianPluginManifestInfo = { id: string; name: string; version?: string };

export type ObsidianVaultConfig = {
  plugins: ObsidianPluginManifestInfo[];
  /** Ids listed in `.obsidian/community-plugins.json`. */
  enabledIds: string[];
};

export type MigrationDialectEntry = {
  id: DialectId;
  plugin: string;
  mode: DialectMode;
  status: DialectStatus;
  occurrences: number;
  files: number;
  /** Up to three vault paths, for "show me where". */
  examples: string[];
};

export type MigrationPluginEntry = {
  id: string;
  name: string;
  version?: string;
  enabled: boolean;
  mode: PluginMode;
  status: PluginStatus;
  /** Dialects from this plugin that actually appear in the vault. */
  usedDialects: DialectId[];
};

export type ObsidianMigrationReport = {
  vault: {
    /** A `.obsidian` config directory was found. */
    isObsidianVault: boolean;
    notes: number;
    canvases: number;
  };
  dialects: MigrationDialectEntry[];
  plugins: MigrationPluginEntry[];
  summary: {
    /** Occurrences of plugin (non-core) dialects across the vault. */
    pluginOccurrences: number;
    /** Of those, how many MindOS fully understands today. */
    pluginUnderstood: number;
  };
};

const MAX_EXAMPLES = 3;

export function buildObsidianMigrationReport(input: {
  files: ReadonlyArray<{ path: string; content: string }>;
  canvasPaths: readonly string[];
  config: ObsidianVaultConfig | null;
}): ObsidianMigrationReport {
  const totals = new Map<DialectId, { occurrences: number; files: number; examples: string[] }>();
  const bump = (id: DialectId, n: number, path: string) => {
    const entry = totals.get(id) ?? { occurrences: 0, files: 0, examples: [] };
    entry.occurrences += n;
    entry.files += 1;
    if (entry.examples.length < MAX_EXAMPLES) entry.examples.push(path);
    totals.set(id, entry);
  };

  for (const file of input.files) {
    const counts = countDialects(file.content, file.path);
    for (const [id, n] of Object.entries(counts) as Array<[DialectId, number]>) bump(id, n, file.path);
  }
  for (const path of input.canvasPaths) bump('canvas', 1, path);

  // Core syntax first, then plugin dialects by how widely this vault uses them.
  const order = new Map(OBSIDIAN_DIALECTS.map((d, i) => [d.id, i]));
  const dialects: MigrationDialectEntry[] = [...totals.entries()]
    .map(([id, t]) => {
      const def = OBSIDIAN_DIALECT_BY_ID.get(id)!;
      return { id, plugin: def.plugin, mode: def.mode, status: def.status, ...t };
    })
    .sort((a, b) => {
      const coreA = a.plugin === 'core' ? 0 : 1;
      const coreB = b.plugin === 'core' ? 0 : 1;
      if (coreA !== coreB) return coreA - coreB;
      if (coreA === 0) return order.get(a.id)! - order.get(b.id)!;
      return b.files - a.files || b.occurrences - a.occurrences;
    });

  const enabled = new Set(input.config?.enabledIds ?? []);
  const plugins: MigrationPluginEntry[] = (input.config?.plugins ?? [])
    .map((plugin) => {
      const known = KNOWN_PLUGINS[plugin.id];
      return {
        id: plugin.id,
        name: plugin.name,
        ...(plugin.version ? { version: plugin.version } : {}),
        enabled: enabled.has(plugin.id),
        mode: known?.mode ?? 'unknown',
        status: known?.status ?? 'unknown',
        usedDialects: dialects.filter((d) => d.plugin === plugin.id).map((d) => d.id),
      } satisfies MigrationPluginEntry;
    })
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));

  const pluginDialects = dialects.filter((d) => d.plugin !== 'core');

  return {
    vault: {
      isObsidianVault: input.config !== null,
      notes: input.files.length,
      canvases: input.canvasPaths.length,
    },
    dialects,
    plugins,
    summary: {
      pluginOccurrences: pluginDialects.reduce((sum, d) => sum + d.occurrences, 0),
      pluginUnderstood: pluginDialects.filter((d) => d.status === 'supported').reduce((sum, d) => sum + d.occurrences, 0),
    },
  };
}
