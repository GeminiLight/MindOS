/**
 * Hybrid search: BM25 + embeddings, merged with Reciprocal Rank Fusion.
 *
 * One implementation for every host (Web, the Product Server, automations).
 * With embeddings off, or while the vector index is still building, it is
 * plain BM25 with no extra work; embedding failures always fall back to BM25.
 * The host supplies BM25, file access and the current embedding config.
 */

import { EmbeddingIndex } from './index.js';
import { embedTexts, type EmbeddingConfig } from './provider.js';

export type HybridSearchResult = {
  path: string;
  snippet: string;
  score: number;
  occurrences: number;
  scoreKind?: 'bm25' | 'rank_fusion';
  /** Found by embedding search but not by keywords. */
  semanticMatch?: boolean;
  /** Cosine similarity (0-1) from embedding search. */
  similarity?: number;
};

/** Whatever the host's keyword search accepts; `limit` is the one field hybrid search reads. */
export type HybridSearchOptions = { limit?: number };

export type HybridSearchHost<O extends HybridSearchOptions = HybridSearchOptions> = {
  mindRoot: string;
  /** The host's keyword search (its own BM25 index and filters). */
  bm25(query: string, options: O): Promise<HybridSearchResult[]> | HybridSearchResult[];
  /** Every file under the mind root, relative paths. */
  listFiles(): string[];
  readText(path: string): string;
  /** Paths excluded from search (.mindosignore). */
  isIgnored?(path: string): boolean;
  /** Current embedding config (resolveEmbeddingConfig of settings.embedding), read per search. */
  getConfig(): EmbeddingConfig | null;
  /** Override for tests; defaults to the shared provider. */
  embed?(config: EmbeddingConfig, texts: string[]): Promise<Float32Array[]>;
  /** Persisted index file (default ~/.mindos/embedding-index.json). */
  persistPath?: string;
  /**
   * A content version (e.g. the tree cache's) for hosts without per-write
   * updateFile calls: when it moves, the index refreshes in the background,
   * re-embedding only files whose content changed.
   */
  getVersion?(): number;
};

export type EmbeddingStatus = { enabled: boolean; ready: boolean; building: boolean; docCount: number };

export type HybridSearch<O extends HybridSearchOptions = HybridSearchOptions> = {
  search(query: string, options?: O): Promise<HybridSearchResult[]>;
  /** Re-embed one file after a write (no-op until the index is ready; skips unchanged content). */
  updateFile(path: string): Promise<void>;
  removeFile(path: string): void;
  /** Drop the vector index (structural change, root switch); it rebuilds on the next search. */
  invalidate(): void;
  status(): EmbeddingStatus;
  /** Resolves once any background index build has finished (tests, shutdown). */
  whenIdle(): Promise<void>;
};

/** RRF constant (standard value from the original paper). */
const RRF_K = 60;

export function createHybridSearch<O extends HybridSearchOptions = HybridSearchOptions>(host: HybridSearchHost<O>): HybridSearch<O> {
  const embed = host.embed ?? embedTexts;
  let config: EmbeddingConfig | null = null;
  let configSignature: string | null = null;
  let building: Promise<void> | null = null;
  let indexedVersion: number | undefined;

  const index = new EmbeddingIndex({
    listFiles: () => host.listFiles(),
    readText: (path) => host.readText(path),
    ...(host.isIgnored ? { isIgnored: (path: string) => host.isIgnored!(path) } : {}),
    embed: async (texts) => {
      if (!config) return [];
      try {
        return await embed(config, texts);
      } catch (error) {
        console.error('[hybrid-search] Embedding failed:', error instanceof Error ? error.message : error);
        return [];
      }
    },
    ...(host.persistPath ? { persistPath: host.persistPath } : {}),
    modelSignature: () => configSignature,
  });

  /** Read the config; a provider or model change invalidates the index (vectors are not comparable). */
  function refreshConfig(): EmbeddingConfig | null {
    config = host.getConfig();
    const signature = config ? `${config.provider}:${config.model}` : null;
    if (signature !== configSignature) {
      if (configSignature !== null) index.invalidate();
      configSignature = signature;
    }
    return config;
  }

  function startBuild(): void {
    if (building) return;
    const version = host.getVersion?.();
    building = index.rebuild(host.mindRoot)
      .then(() => { indexedVersion = version; })
      .catch(() => {})
      .finally(() => { building = null; });
  }

  return {
    async search(query, options = {} as O) {
      const limit = typeof options.limit === 'number' ? options.limit : 20;
      const bm25Results = await host.bm25(query, { ...options, limit: limit * 2 });
      if (!refreshConfig()) return bm25Results.slice(0, limit);

      if (!index.isBuiltFor(host.mindRoot)) {
        // A persisted index from an earlier run is good enough to answer now.
        if (!index.load(host.mindRoot)) {
          startBuild();
          return bm25Results.slice(0, limit);
        }
        // Loaded from disk: changes since it was written are picked up by a refresh.
        indexedVersion = undefined;
      }
      if (!index.isReady()) return bm25Results.slice(0, limit);
      // Content moved since the last build: refresh behind this query.
      if (host.getVersion && host.getVersion() !== indexedVersion) startBuild();

      const embeddingResults = await index.search(query, limit * 2);
      if (index.needsRebuild()) {
        // Built by another model (e.g. a pre-signature persisted file): rebuild
        // with the current one; keyword results answer meanwhile.
        index.invalidate();
        startBuild();
        return bm25Results.slice(0, limit);
      }
      if (embeddingResults.length === 0) return bm25Results.slice(0, limit);
      return rrfMerge((path) => host.readText(path), bm25Results, embeddingResults, limit);
    },
    async updateFile(path) {
      if (!refreshConfig() || !index.isReady()) return;
      await index.updateFile(host.mindRoot, path).catch(() => {});
    },
    removeFile(path) {
      index.removeFile(path);
    },
    invalidate() {
      index.invalidate();
    },
    status() {
      return {
        enabled: Boolean(host.getConfig()),
        ready: index.isReady(),
        building: index.isBuilding(),
        docCount: index.getDocCount(),
      };
    },
    async whenIdle() {
      while (building) await building;
    },
  };
}

/**
 * Reciprocal Rank Fusion — merges two ranked lists.
 *
 * score(doc) = 1/(k + rank_bm25) + 1/(k + rank_embedding)
 *
 * Documents appearing in only one list get only that term.
 * This naturally balances exact keyword matches with semantic matches.
 *
 * For semantic-only matches (no BM25 hit), reads file content to provide
 * a meaningful snippet instead of just showing similarity score.
 */
function rrfMerge(
  readText: (path: string) => string,
  bm25Results: HybridSearchResult[],
  embeddingResults: { path: string; similarity: number }[],
  limit: number,
): HybridSearchResult[] {
  const rrfScores = new Map<string, number>();
  const snippets = new Map<string, string>();
  const bm25Scores = new Map<string, number>();
  const semanticSimilarity = new Map<string, number>();

  // BM25 ranks
  for (let i = 0; i < bm25Results.length; i++) {
    const r = bm25Results[i]!;
    const rank = i + 1;
    rrfScores.set(r.path, (rrfScores.get(r.path) ?? 0) + 1 / (RRF_K + rank));
    snippets.set(r.path, r.snippet);
    bm25Scores.set(r.path, r.score);
  }

  // Embedding ranks
  for (let i = 0; i < embeddingResults.length; i++) {
    const r = embeddingResults[i]!;
    const rank = i + 1;
    rrfScores.set(r.path, (rrfScores.get(r.path) ?? 0) + 1 / (RRF_K + rank));
    semanticSimilarity.set(r.path, r.similarity);

    // If embedding found a doc that BM25 didn't, read file for snippet
    if (!snippets.has(r.path)) {
      const snippet = getSemanticSnippet(readText, r.path, r.similarity);
      snippets.set(r.path, snippet);
    }
  }

  // Sort by RRF score
  const merged = [...rrfScores.entries()]
    .sort(([, a], [, b]) => b - a)
    .slice(0, limit)
    .map(([filePath, rrfScore]) => ({
      path: filePath,
      snippet: snippets.get(filePath) ?? '',
      score: rrfScore,
      scoreKind: 'rank_fusion' as const,
      occurrences: bm25Scores.has(filePath) ? 1 : 0, // mark whether BM25 contributed
      // Add semantic match indicator for UI
      semanticMatch: semanticSimilarity.has(filePath) && !bm25Scores.has(filePath),
      similarity: semanticSimilarity.get(filePath),
    }));

  return merged;
}

/**
 * Get a meaningful snippet for semantic-only matches by reading file content.
 * Returns first ~200 characters of the file, or a fallback message on error.
 */
function getSemanticSnippet(readText: (path: string) => string, filePath: string, similarity: number): string {
  const SNIPPET_LENGTH = 200;

  try {
    const content = readText(filePath);
    if (!content || content.trim().length === 0) {
      return `Semantic match (similarity: ${similarity.toFixed(2)})`;
    }

    // Remove markdown heading prefix if file starts with one
    let cleanContent = content.trim();
    if (cleanContent.startsWith('#')) {
      const firstNewline = cleanContent.indexOf('\n');
      if (firstNewline > 0 && firstNewline < 100) {
        // Extract title from heading
        const title = cleanContent.slice(0, firstNewline).replace(/^#+\s*/, '').trim();
        const rest = cleanContent.slice(firstNewline + 1).trim();
        if (rest.length > 0) {
          cleanContent = `${title}: ${rest}`;
        } else {
          cleanContent = title;
        }
      }
    }

    // Truncate and add ellipsis if needed
    if (cleanContent.length > SNIPPET_LENGTH) {
      // Try to break at word boundary
      const truncated = cleanContent.slice(0, SNIPPET_LENGTH);
      const lastSpace = truncated.lastIndexOf(' ');
      if (lastSpace > SNIPPET_LENGTH * 0.7) {
        return truncated.slice(0, lastSpace) + '...';
      }
      return truncated + '...';
    }

    return cleanContent;
  } catch {
    // File read failed — return minimal info
    return `Semantic match (similarity: ${similarity.toFixed(2)})`;
  }
}
