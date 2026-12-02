/**
 * GET /api/obsidian/migration-report
 *
 * Read-only check-up of the current vault: which Obsidian plugins it carries
 * and which plugin dialects its notes actually use. Never writes anything.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import {
  buildObsidianMigrationReport,
  isLikelyBinaryText,
  type ObsidianMigrationReport,
  type ObsidianPluginManifestInfo,
  type ObsidianVaultConfig,
} from '../../foundation/shared/obsidian/index.js';
import { collectAllFilesFromMindRoot, readTextFileFromMindRoot } from '../mind-root-files.js';
import { json, type MindosServerResponse } from '../response.js';

export type ObsidianMigrationServices = {
  mindRoot?: string;
  collectAllFiles?: () => string[];
  readTextFile?: (path: string) => string;
  /** Cheap change signal; when present the report is cached per version. */
  getTreeVersion?: () => number;
  /** Read `.obsidian` plugin metadata; null when the vault has none. */
  readObsidianConfig?: () => ObsidianVaultConfig | null;
};

export type ObsidianMigrationReportResponse = Omit<ObsidianMigrationReport, 'vault'> & {
  vault: ObsidianMigrationReport['vault'] & {
    /** Files that could not be read or exceeded the size budget. */
    skipped: number;
    /** The note limit was reached; counts cover only the first notes. */
    truncated: boolean;
  };
};

/** A single note larger than this is almost certainly not hand-written prose. */
const MAX_FILE_CHARS = 2 * 1024 * 1024;
/** Bound the scan so a huge vault cannot stall the request. */
const MAX_NOTES = 20_000;
const MAX_PLUGINS = 500;
const MAX_MANIFEST_BYTES = 64 * 1024;

/* ── default .obsidian reader ────────────────────────────────────────────── */

function readJsonFile(path: string, maxBytes: number): unknown {
  try {
    if (statSync(path).size > maxBytes) return null;
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Read plugin manifests and the enabled list straight from `.obsidian`, which
 * the normal vault walk deliberately skips. Only plain directories are
 * considered and every file is size-bounded; a malformed manifest is ignored
 * rather than failing the report.
 */
export function readObsidianConfigFromMindRoot(mindRoot: string): ObsidianVaultConfig | null {
  const configDir = join(mindRoot, '.obsidian');
  if (!existsSync(configDir)) return null;

  const plugins: ObsidianPluginManifestInfo[] = [];
  const pluginsDir = join(configDir, 'plugins');
  if (existsSync(pluginsDir)) {
    for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
      if (plugins.length >= MAX_PLUGINS) break;
      if (!entry.isDirectory()) continue; // skips symlinks and stray files
      const manifest = readJsonFile(join(pluginsDir, entry.name, 'manifest.json'), MAX_MANIFEST_BYTES) as
        { id?: unknown; name?: unknown; version?: unknown } | null;
      if (!manifest || typeof manifest.id !== 'string' || !manifest.id) continue;
      plugins.push({
        id: manifest.id,
        name: typeof manifest.name === 'string' && manifest.name ? manifest.name : manifest.id,
        ...(typeof manifest.version === 'string' ? { version: manifest.version } : {}),
      });
    }
  }

  const enabled = readJsonFile(join(configDir, 'community-plugins.json'), MAX_MANIFEST_BYTES);
  const enabledIds = Array.isArray(enabled) ? enabled.filter((id): id is string => typeof id === 'string') : [];

  return { plugins, enabledIds };
}

/* ── handler ─────────────────────────────────────────────────────────────── */

let cache: { key: string; version: number; body: ObsidianMigrationReportResponse } | null = null;

export function resetObsidianMigrationReportCacheForTests(): void {
  cache = null;
}

function buildReport(services: ObsidianMigrationServices): ObsidianMigrationReportResponse {
  const mindRoot = services.mindRoot;
  const allFiles = services.collectAllFiles
    ? services.collectAllFiles()
    : mindRoot ? collectAllFilesFromMindRoot(mindRoot) : [];
  const read = services.readTextFile
    ?? (mindRoot ? (path: string) => readTextFileFromMindRoot(mindRoot, path) : () => { throw new Error('no vault'); });

  const notePaths = allFiles.filter((p) => extname(p).toLowerCase() === '.md');
  const canvasPaths = allFiles.filter((p) => extname(p).toLowerCase() === '.canvas');
  const truncated = notePaths.length > MAX_NOTES;

  const files: Array<{ path: string; content: string }> = [];
  let skipped = 0;
  for (const path of notePaths.slice(0, MAX_NOTES)) {
    try {
      const content = read(path);
      if (content.length > MAX_FILE_CHARS) { skipped += 1; continue; }
      // A binary file with a .md name decodes into noise that matches dialect
      // patterns at random; it is not a note, so it is skipped, not scanned.
      if (isLikelyBinaryText(content)) { skipped += 1; continue; }
      files.push({ path, content });
    } catch {
      skipped += 1;
    }
  }

  let config: ObsidianVaultConfig | null = null;
  try {
    config = services.readObsidianConfig
      ? services.readObsidianConfig()
      : mindRoot ? readObsidianConfigFromMindRoot(mindRoot) : null;
  } catch {
    // An unreadable config should not hide the dialect findings.
    config = null;
  }

  const report = buildObsidianMigrationReport({ files, canvasPaths, config });
  return { ...report, vault: { ...report.vault, skipped, truncated } };
}

export function handleObsidianMigrationReport(
  services: ObsidianMigrationServices,
): MindosServerResponse<ObsidianMigrationReportResponse> {
  const version = services.getTreeVersion?.();
  const key = services.mindRoot ?? '';
  if (version !== undefined && cache && cache.key === key && cache.version === version) {
    return json(cache.body);
  }
  const body = buildReport(services);
  if (version !== undefined) cache = { key, version, body };
  return json(body);
}
