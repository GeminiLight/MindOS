/**
 * The embedding index must not re-embed unchanged content (content-hash
 * dedup), and the incremental updateFile channel must work for single-file
 * changes. Ported from packages/web/__tests__/core/embedding-index-dedup.test.ts.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cosineSimilarity, EmbeddingIndex } from './index.js';

const files = new Map<string, string>();
const ignored = new Set<string>();
const embed = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));

function seedFile(_root: string, relativePath: string, content: string): void {
  files.set(relativePath, content);
}

function createIndex(persistDir: string): EmbeddingIndex {
  return new EmbeddingIndex({
    // Like the real tree walk, never lists dependency folders.
    listFiles: () => [...files.keys()].filter((filePath) => !filePath.startsWith('node_modules/')),
    readText: (filePath) => {
      const content = files.get(filePath);
      if (content === undefined) throw new Error(`ENOENT: ${filePath}`);
      return content;
    },
    isIgnored: (filePath) => [...ignored].some((prefix) => filePath === prefix || filePath.startsWith(`${prefix}/`)),
    embed: (texts) => embed(texts),
    persistPath: path.join(persistDir, 'embedding-index.json'),
  });
}
describe('EmbeddingIndex content-hash dedup', () => {
  let mindRoot: string;
  let persistDir: string;
  let index: EmbeddingIndex;

  beforeEach(() => {
    files.clear();
    ignored.clear();
    mindRoot = '/mind';
    persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindos-embed-'));
    seedFile(mindRoot, 'a.md', 'first document about apples');
    seedFile(mindRoot, 'b.md', 'second document about bananas');
    index = createIndex(persistDir);
    embed.mockClear();
  });

  afterEach(() => {
    fs.rmSync(persistDir, { recursive: true, force: true });
  });

  it('embeds every md/csv file on the first rebuild', async () => {
    await index.rebuild(mindRoot);
    expect(index.getDocCount()).toBe(2);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]![0]).toHaveLength(2);
  });

  it('skips re-embedding unchanged files on a subsequent rebuild', async () => {
    await index.rebuild(mindRoot);
    embed.mockClear();
    await index.rebuild(mindRoot);
    expect(index.getDocCount()).toBe(2);
    expect(embed).not.toHaveBeenCalled();
  });

  it('re-embeds only the changed file on rebuild', async () => {
    await index.rebuild(mindRoot);
    embed.mockClear();
    seedFile(mindRoot, 'a.md', 'first document rewritten about apricots');
    await index.rebuild(mindRoot);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]![0]).toHaveLength(1);
    expect(index.getDocCount()).toBe(2);
  });

  it('drops vectors of deleted files on rebuild', async () => {
    await index.rebuild(mindRoot);
    files.delete('b.md');
    await index.rebuild(mindRoot);
    expect(index.getDocCount()).toBe(1);
  });

  it('embeds newly added files on rebuild without touching existing ones', async () => {
    await index.rebuild(mindRoot);
    embed.mockClear();
    seedFile(mindRoot, 'c.md', 'third document about cherries');
    await index.rebuild(mindRoot);
    expect(index.getDocCount()).toBe(3);
    expect(embed.mock.calls[0]![0]).toHaveLength(1);
  });

  it('updateFile skips embedding when content is unchanged', async () => {
    await index.rebuild(mindRoot);
    embed.mockClear();
    await index.updateFile(mindRoot, 'a.md');
    expect(embed).not.toHaveBeenCalled();
  });

  it('updateFile re-embeds when content changed', async () => {
    await index.rebuild(mindRoot);
    embed.mockClear();
    seedFile(mindRoot, 'a.md', 'first document changed to avocados');
    await index.updateFile(mindRoot, 'a.md');
    expect(embed).toHaveBeenCalledTimes(1);
  });

  it('updateFile indexes a brand-new file', async () => {
    await index.rebuild(mindRoot);
    seedFile(mindRoot, 'new.md', 'fresh content about figs');
    await index.updateFile(mindRoot, 'new.md');
    expect(index.getDocCount()).toBe(3);
  });

  it('updateFile removes files ignored by .mindosignore', async () => {
    await index.rebuild(mindRoot);
    embed.mockClear();
    seedFile(mindRoot, 'private/secret.md', 'fresh private content about grapes');
    await index.updateFile(mindRoot, 'private/secret.md');
    expect(index.getDocCount()).toBe(3);

    ignored.add('private');
    await index.updateFile(mindRoot, 'private/secret.md');
    expect(index.getDocCount()).toBe(2);
    expect(embed).toHaveBeenCalledTimes(1);
  });

  it('updateFile tolerates a missing file (no crash, no embedding call)', async () => {
    await index.rebuild(mindRoot);
    embed.mockClear();
    await index.updateFile(mindRoot, 'does-not-exist.md');
    expect(embed).not.toHaveBeenCalled();
  });

  it('removeFile clears the vector and the hash so re-add embeds again', async () => {
    await index.rebuild(mindRoot);
    index.removeFile('a.md');
    expect(index.getDocCount()).toBe(1);
    embed.mockClear();
    await index.rebuild(mindRoot);
    expect(index.getDocCount()).toBe(2);
    expect(embed.mock.calls[0]![0]).toHaveLength(1);
  });

  it('persists hashes so a fresh instance skips unchanged files after load', async () => {
    await index.rebuild(mindRoot);
    const fresh = createIndex(persistDir);
    expect(fresh.load(mindRoot)).toBe(true);
    embed.mockClear();
    await fresh.rebuild(mindRoot);
    expect(embed).not.toHaveBeenCalled();
  });

  it('filters ignored or stale paths from a persisted embedding index', async () => {
    await index.rebuild(mindRoot);
    seedFile(mindRoot, 'node_modules/pkg/index.md', 'dependency content should stay ignored');

    const persistedPath = path.join(persistDir, 'embedding-index.json');
    const persisted = JSON.parse(fs.readFileSync(persistedPath, 'utf-8')) as {
      docCount: number;
      vectors: Record<string, number[]>;
      hashes: Record<string, string>;
    };
    persisted.docCount = 3;
    persisted.vectors['node_modules/pkg/index.md'] = [1, 0, 0];
    persisted.hashes['node_modules/pkg/index.md'] = 'stale-ignored-hash';
    fs.writeFileSync(persistedPath, JSON.stringify(persisted), 'utf-8');

    const fresh = createIndex(persistDir);
    expect(fresh.load(mindRoot)).toBe(true);

    expect(fresh.getDocCount()).toBe(2);
    expect(fresh.searchByVector(new Float32Array([1, 0, 0])).map((result) => result.path))
      .not.toContain('node_modules/pkg/index.md');
  });
});

describe('cosineSimilarity', () => {
  it('returns 1 for identical vectors', () => {
    const a = new Float32Array([1, 2, 3]);
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 5);
  });

  it('returns 0 for orthogonal vectors', () => {
    const a = new Float32Array([1, 0, 0]);
    const b = new Float32Array([0, 1, 0]);
    expect(cosineSimilarity(a, b)).toBeCloseTo(0, 5);
  });

  it('returns close to 1 for similar vectors', () => {
    const a = new Float32Array([1, 2, 3]);
    const b = new Float32Array([1.1, 2.1, 3.1]);
    expect(cosineSimilarity(a, b)).toBeGreaterThan(0.99);
  });

  it('returns 0 for zero vectors', () => {
    const a = new Float32Array([0, 0, 0]);
    const b = new Float32Array([1, 2, 3]);
    expect(cosineSimilarity(a, b)).toBe(0);
  });

  it('returns 0 for mismatched dimensions', () => {
    const a = new Float32Array([1, 2]);
    const b = new Float32Array([1, 2, 3]);
    expect(cosineSimilarity(a, b)).toBe(0);
  });

  it('returns 0 for empty vectors', () => {
    const a = new Float32Array([]);
    const b = new Float32Array([]);
    expect(cosineSimilarity(a, b)).toBe(0);
  });

  it('clamps result to [0,1]', () => {
    // Normalized embedding vectors should naturally stay in [0,1]
    const a = new Float32Array([0.5, 0.5, 0.5]);
    const b = new Float32Array([0.5, 0.5, 0.5]);
    const sim = cosineSimilarity(a, b);
    expect(sim).toBeGreaterThanOrEqual(0);
    expect(sim).toBeLessThanOrEqual(1);
  });
});

// ── Test hybrid search fallback behavior ──
