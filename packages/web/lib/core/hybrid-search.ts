/**
 * Web host for core's hybrid search (BM25 + embeddings with RRF,
 * `@geminilight/mindos/server` createHybridSearch): the same implementation
 * the Product Server and automations use. This module only wires in what is
 * Web's own: its BM25 adapter (PDF text, scaffold exclusions), its file tree,
 * `.mindosignore`, and settings. One instance per mind root.
 */

import {
  createHybridSearch,
  resolveEmbeddingConfig,
  type HybridEmbeddingStatus as EmbeddingStatus,
  type HybridSearch,
} from '@geminilight/mindos/server';
import { readSettings } from '@/lib/settings';
import { ensureCoreSearchIndexReady, searchFiles as bm25Search } from './search';
import { readFile } from './fs-ops';
import { collectAllFiles, isIgnoredTreePath, readMindosIgnoreFile } from './tree';
import type { SearchOptions, SearchResult } from './types';

const instances = new Map<string, HybridSearch<SearchOptions>>();
let lastUsedRoot: string | null = null;

function embeddingConfig() {
  try {
    return resolveEmbeddingConfig(readSettings().embedding);
  } catch {
    return null;
  }
}

function hybridFor(mindRoot: string): HybridSearch<SearchOptions> {
  let hybrid = instances.get(mindRoot);
  if (!hybrid) {
    hybrid = createHybridSearch<SearchOptions>({
      mindRoot,
      bm25: async (query, options) => {
        await ensureCoreSearchIndexReady(mindRoot);
        return bm25Search(mindRoot, query, options);
      },
      listFiles: () => collectAllFiles(mindRoot),
      readText: (filePath) => readFile(mindRoot, filePath),
      isIgnored: (filePath) => isIgnoredTreePath(filePath, undefined, readMindosIgnoreFile(mindRoot)),
      getConfig: embeddingConfig,
    });
    instances.set(mindRoot, hybrid);
  }
  lastUsedRoot = mindRoot;
  return hybrid;
}

/** Keyword search, plus semantic matches when embeddings are on and the index is ready. */
export async function hybridSearch(mindRoot: string, query: string, opts: SearchOptions = {}): Promise<SearchResult[]> {
  return hybridFor(mindRoot).search(query, opts);
}

// ── Incremental index management (called from search.ts on file mutations) ──

/** Update embedding for a single file after write. Non-blocking. */
export function updateEmbeddingFile(mindRoot: string, filePath: string): void {
  void instances.get(mindRoot)?.updateFile(filePath);
}

/** Remove a file from the embedding index after delete. */
export function removeEmbeddingFile(filePath: string): void {
  for (const hybrid of instances.values()) hybrid.removeFile(filePath);
}

/** Invalidate the embedding index entirely. */
export function invalidateEmbeddingIndex(): void {
  for (const hybrid of instances.values()) hybrid.invalidate();
}

/** Embedding index status of the mind root searched last (for Settings). */
export function getEmbeddingStatus(): EmbeddingStatus {
  const hybrid = lastUsedRoot ? instances.get(lastUsedRoot) : undefined;
  return hybrid?.status() ?? { enabled: Boolean(embeddingConfig()), ready: false, building: false, docCount: 0 };
}
