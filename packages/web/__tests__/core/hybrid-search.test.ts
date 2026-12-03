import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Web host for core's hybrid search: it must feed core Web's own BM25
 * adapter, file tree and settings. The algorithm itself is tested in core
 * (packages/mindos/src/server/embedding).
 */

const files: Record<string, string> = {
  'pets/cats.md': '# Cats\nAll about the cat.',
  'pets/lions.md': '# Big felines\nLions and tigers.',
};

function vectorFor(text: string): number[] {
  return [/cat|feline/i.test(text) ? 1 : 0.01, /tax/i.test(text) ? 1 : 0];
}

function mockWeb(embedding: unknown) {
  vi.doMock('@/lib/settings', () => ({ readSettings: () => ({ embedding }) }));
  vi.doMock('@/lib/core/search', () => ({
    ensureCoreSearchIndexReady: vi.fn().mockResolvedValue({ cacheState: 'hit', fileCount: 2 }),
    searchFiles: (_root: string, query: string) => Object.entries(files)
      .filter(([, text]) => text.toLowerCase().includes(query))
      .map(([path]) => ({ path, snippet: `bm25:${path}`, score: 10, occurrences: 1 })),
  }));
  vi.doMock('@/lib/core/fs-ops', () => ({ readFile: (_root: string, filePath: string) => files[filePath] ?? '' }));
  vi.doMock('@/lib/core/tree', () => ({
    collectAllFiles: () => Object.keys(files),
    isIgnoredTreePath: () => false,
    readMindosIgnoreFile: () => [],
  }));
}

describe('Web hybrid search host', () => {
  let home: string;
  beforeEach(() => {
    vi.resetModules();
    // The index persists under ~/.mindos; never let a test write the real one.
    home = mkdtempSync(join(tmpdir(), 'mindos-web-hybrid-home-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.doUnmock('@/lib/settings');
    rmSync(home, { recursive: true, force: true });
  });

  it('is Web keyword search when embeddings are off', async () => {
    mockWeb(undefined);
    const { hybridSearch, getEmbeddingStatus } = await import('@/lib/core/hybrid-search');
    expect(await hybridSearch('/tmp/mind-web-hybrid-off', 'cat')).toEqual([
      { path: 'pets/cats.md', snippet: 'bm25:pets/cats.md', score: 10, occurrences: 1 },
    ]);
    expect(getEmbeddingStatus()).toMatchObject({ enabled: false, ready: false });
  });

  it('adds semantic matches from Web files once the index is built', async () => {
    mockWeb({ enabled: true, provider: 'api', baseUrl: 'http://embeddings.test/v1', model: 'fake' });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      const { input } = JSON.parse(init.body) as { input: string[] };
      return new Response(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: vectorFor(text) })) }));
    }));
    const { hybridSearch, getEmbeddingStatus } = await import('@/lib/core/hybrid-search');
    // A unique root so no persisted index from another test applies.
    const root = `/tmp/mind-web-hybrid-${Date.now()}`;

    let results = await hybridSearch(root, 'cat');
    for (let i = 0; i < 50 && !results.some((r) => r.semanticMatch); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      results = await hybridSearch(root, 'cat');
    }
    expect(results.find((r) => r.path === 'pets/lions.md')).toMatchObject({ semanticMatch: true, snippet: 'Big felines: Lions and tigers.' });
    expect(getEmbeddingStatus()).toMatchObject({ enabled: true, ready: true, docCount: 2 });
    expect(existsSync(join(home, '.mindos', 'embedding-index.json'))).toBe(true);
  });
});
