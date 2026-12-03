/**
 * In-memory embedding vector index with JSON persistence
 * (~/.mindos/embedding-index.json, format version 1, shared by every host).
 *
 * One vector per .md / .csv file; brute-force cosine (fast enough for a few
 * thousand notes, ~2ms per 1000). Incremental: content-hash dedup re-embeds
 * only changed files. The host supplies file listing, reading and embedding.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_CONTENT_LENGTH = 8_000; // Truncate long files (embedding context window)

/** Content hash used for embedding dedup — cheap and collision-safe enough. */
function contentHash(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex');
}

export interface EmbeddingSearchResult {
  path: string;
  similarity: number; // 0..1 cosine similarity
}

export interface EmbeddingIndexOptions {
  /** Every file under the mind root (relative paths); only .md / .csv are embedded. */
  listFiles(): string[];
  readText(path: string): string;
  /** Paths excluded from search (.mindosignore). */
  isIgnored?(path: string): boolean;
  /** Embed texts with the current config; [] on failure. */
  embed(texts: string[]): Promise<Float32Array[]>;
  /** Persisted index file (default ~/.mindos/embedding-index.json). */
  persistPath?: string;
  /**
   * Identifies the embedding model (`provider:model`). Vectors from different
   * models are not comparable, so a persisted index from another model is not loaded.
   */
  modelSignature?(): string | null;
}

function isEmbeddable(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ext === '.md' || ext === '.csv';
}

export class EmbeddingIndex {
  /** filePath → Float32Array (embedding vector) */
  private vectors = new Map<string, Float32Array>();
  /** filePath → sha1 of the embedded text — skip re-embedding unchanged content. */
  private fileHashes = new Map<string, string>();
  private dimensions = 0;
  private builtForRoot: string | null = null;
  /** Set when a query's dimensions disagree with the index: it was built by another model. */
  private dimensionMismatch = false;

  constructor(private readonly host: EmbeddingIndexOptions) {}

  /** Whether a full build or load has been done for this root. */
  private _ready = false;

  /** Background build in progress — callers should not wait, just use BM25. */
  private _building = false;

  isReady(): boolean { return this._ready; }
  isBuilding(): boolean { return this._building; }

  /** Number of indexed documents. */
  getDocCount(): number { return this.vectors.size; }

  /** Current index dimensions (0 if not built). */
  getDimensions(): number { return this.dimensions; }

  // ── Build ────────────────────────────────────────────────────────

  /**
   * Full rebuild with content-hash dedup: only files whose content changed
   * since the last build (or that are new) are re-embedded; vectors of
   * deleted files are dropped. Runs async — returns immediately.
   * Callers should check isReady() before calling search().
   */
  async rebuild(mindRoot: string): Promise<void> {
    if (this._building) return;
    this._building = true;

    try {
      const allFiles = this.host.listFiles();
      /** filePath → embeddable text for every md/csv file currently on disk. */
      const current = new Map<string, { text: string; hash: string }>();

      for (const filePath of allFiles) {
        if (!isEmbeddable(filePath) || this.host.isIgnored?.(filePath)) continue;

        let content: string;
        try { content = this.host.readText(filePath); } catch { continue; }

        // Prepend file path as context
        const text = `${filePath}\n${content}`.slice(0, MAX_CONTENT_LENGTH);
        current.set(filePath, { text, hash: contentHash(text) });
      }

      // Drop vectors/hashes of files that no longer exist.
      for (const filePath of [...this.vectors.keys()]) {
        if (!current.has(filePath)) {
          this.vectors.delete(filePath);
          this.fileHashes.delete(filePath);
        }
      }

      // Embed only new or changed files.
      const toEmbedPaths: string[] = [];
      const toEmbedTexts: string[] = [];
      for (const [filePath, { text, hash }] of current) {
        if (this.vectors.has(filePath) && this.fileHashes.get(filePath) === hash) continue;
        toEmbedPaths.push(filePath);
        toEmbedTexts.push(text);
      }

      if (toEmbedPaths.length > 0) {
        const vectors = await this.host.embed(toEmbedTexts);

        if (vectors.length !== toEmbedTexts.length) {
          console.error(`[embedding-index] Expected ${toEmbedTexts.length} vectors, got ${vectors.length}`);
          this._building = false;
          return;
        }

        if (vectors[0] && this.dimensions === 0) {
          this.dimensions = vectors[0].length;
        }
        toEmbedPaths.forEach((filePath, i) => {
          this.vectors.set(filePath, vectors[i]!);
          this.fileHashes.set(filePath, current.get(filePath)!.hash);
        });
      }

      this.builtForRoot = mindRoot;
      this._ready = true;

      // Persist in background
      try { this.persist(); } catch { /* non-critical */ }
    } catch (err) {
      console.error('[embedding-index] Rebuild failed:', err instanceof Error ? err.message : err);
    } finally {
      this._building = false;
    }
  }

  // ── Incremental updates ──────────────────────────────────────────

  /** Add or update a single file's embedding (skips unchanged content). */
  async updateFile(mindRoot: string, filePath: string): Promise<void> {
    if (!this._ready) return;
    if (this.host.isIgnored?.(filePath)) {
      this.removeFile(filePath);
      return;
    }
    if (!isEmbeddable(filePath)) return;

    let content: string;
    try { content = this.host.readText(filePath); } catch { return; }

    const text = `${filePath}\n${content}`.slice(0, MAX_CONTENT_LENGTH);
    const hash = contentHash(text);
    // Content unchanged → keep the existing vector (no embedding call).
    if (this.vectors.has(filePath) && this.fileHashes.get(filePath) === hash) return;

    const vector = (await this.host.embed([text]))[0];
    if (vector) {
      this.vectors.set(filePath, vector);
      this.fileHashes.set(filePath, hash);
      if (this.dimensions === 0) this.dimensions = vector.length;
    }
  }

  /** Remove a file from the index (vector and hash, so a re-add embeds again). */
  removeFile(filePath: string): void {
    this.vectors.delete(filePath);
    this.fileHashes.delete(filePath);
  }

  // ── Search ───────────────────────────────────────────────────────

  /**
   * Find the top-K most similar documents to the query vector.
   * Returns results sorted by descending similarity.
   *
   * Validates query vector dimensions match index dimensions.
   * Returns empty array (graceful degradation) on mismatch.
   */
  searchByVector(queryVector: Float32Array, topK: number = 20): EmbeddingSearchResult[] {
    if (!this._ready || this.vectors.size === 0) return [];

    // Dimension validation: query must match index dimensions
    if (this.dimensions > 0 && queryVector.length !== this.dimensions) {
      this.dimensionMismatch = true;
      console.warn(
        `[embedding-index] Dimension mismatch: query has ${queryVector.length} dimensions, ` +
        `index has ${this.dimensions}. Returning empty results.`
      );
      return [];
    }

    const results: EmbeddingSearchResult[] = [];

    for (const [filePath, docVector] of this.vectors) {
      const sim = cosineSimilarity(queryVector, docVector);
      results.push({ path: filePath, similarity: sim });
    }

    results.sort((a, b) => b.similarity - a.similarity);
    return results.slice(0, topK);
  }

  /**
   * Search by text query: embed the query, then find similar docs.
   * Returns empty array if embedding fails or index not ready.
   */
  async search(query: string, topK: number = 20): Promise<EmbeddingSearchResult[]> {
    if (!this._ready) return [];

    const queryVector = (await this.host.embed([query]))[0];
    if (!queryVector) return [];

    return this.searchByVector(queryVector, topK);
  }

  // ── Persistence ──────────────────────────────────────────────────

  private get persistPath(): string {
    return this.host.persistPath ?? path.join(os.homedir(), '.mindos', 'embedding-index.json');
  }

  /** Serialize to disk. */
  persist(): void {
    if (this.vectors.size === 0) return;

    const data: PersistedEmbeddingIndex = {
      version: 1,
      builtForRoot: this.builtForRoot ?? '',
      dimensions: this.dimensions,
      docCount: this.vectors.size,
      timestamp: Date.now(),
      ...(this.host.modelSignature?.() ? { model: this.host.modelSignature!()! } : {}),
      vectors: {},
      hashes: Object.fromEntries(this.fileHashes),
    };

    for (const [filePath, vec] of this.vectors) {
      // Store as regular number array for JSON serialization
      data.vectors[filePath] = Array.from(vec);
    }

    // Write-then-rename: a crash or a concurrent reader never sees half a file.
    const target = this.persistPath;
    const temporary = `${target}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(temporary, JSON.stringify(data), 'utf-8');
      fs.renameSync(temporary, target);
    } catch {
      try { fs.rmSync(temporary, { force: true }); } catch { /* non-critical */ }
    }
  }

  /**
   * Load from disk. Returns true if loaded successfully.
   * Staleness check: file count must match and root must match.
   */
  load(mindRoot: string): boolean {
    try {
      const raw = fs.readFileSync(this.persistPath, 'utf-8');
      const data: PersistedEmbeddingIndex = JSON.parse(raw);

      if (data.version !== 1 || data.builtForRoot !== mindRoot) return false;
      // Files written before the model was recorded are accepted; a dimension
      // mismatch at query time still forces a rebuild for those.
      const signature = this.host.modelSignature?.();
      if (data.model && signature && data.model !== signature) return false;

      // Basic staleness: check file count
      const currentEmbeddableFiles = new Set(this.host.listFiles().filter((f) => isEmbeddable(f) && !this.host.isIgnored?.(f)));
      const mdCsvCount = currentEmbeddableFiles.size;

      // Allow some drift (files added/removed since last persist)
      // If >10% drift, force rebuild
      if (Math.abs(mdCsvCount - data.docCount) > Math.max(5, mdCsvCount * 0.1)) {
        return false;
      }

      this.vectors.clear();
      this.fileHashes.clear();
      this.dimensions = data.dimensions;
      for (const [filePath, arr] of Object.entries(data.vectors)) {
        if (!currentEmbeddableFiles.has(filePath)) continue;
        this.vectors.set(filePath, new Float32Array(arr));
      }
      for (const [filePath, hash] of Object.entries(data.hashes ?? {})) {
        if (!currentEmbeddableFiles.has(filePath)) continue;
        this.fileHashes.set(filePath, hash);
      }
      this.builtForRoot = data.builtForRoot;
      this._ready = true;

      return true;
    } catch {
      return false;
    }
  }

  /** True once a query showed the index was built by a different model; the caller rebuilds. */
  needsRebuild(): boolean { return this.dimensionMismatch; }

  /** Clear all state. */
  invalidate(): void {
    this.dimensionMismatch = false;
    this.vectors.clear();
    this.fileHashes.clear();
    this.dimensions = 0;
    this.builtForRoot = null;
    this._ready = false;
  }

  /** Check if index is built for this root. */
  isBuiltFor(mindRoot: string): boolean {
    return this._ready && this.builtForRoot === mindRoot;
  }
}

// ── Math ─────────────────────────────────────────────────────────

/** Cosine similarity between two vectors. Returns 0..1 (clamped). */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;

  // Clamp to [0, 1] — embeddings from the same model are usually positive,
  // but numerical noise can push slightly below 0 or above 1.
  return Math.max(0, Math.min(1, dot / denom));
}

// ── Persistence types ────────────────────────────────────────────

interface PersistedEmbeddingIndex {
  version: number;
  builtForRoot: string;
  dimensions: number;
  docCount: number;
  timestamp: number;
  /** `provider:model` that produced the vectors (absent in files from before it was recorded). */
  model?: string;
  vectors: Record<string, number[]>;
  /** sha1 per file for embedding dedup (absent in pre-dedup persisted files). */
  hashes?: Record<string, string>;
}
