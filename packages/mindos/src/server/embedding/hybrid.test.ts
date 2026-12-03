import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHybridSearch, type HybridSearchHost } from './hybrid.js';

/**
 * Hybrid search (BM25 + embeddings, fused by RRF) shared by every host. These
 * use a fake embedder: each text becomes a vector over a tiny vocabulary, so
 * "semantic" neighbours are documents sharing a concept word.
 */

const VOCAB = ['cat', 'feline', 'dog', 'canine', 'tax', 'invoice'];
const CONCEPT: Record<string, number> = { cat: 0, feline: 0, dog: 1, canine: 1, tax: 2, invoice: 2 };

function fakeEmbed(texts: string[]): Promise<Float32Array[]> {
  return Promise.resolve(texts.map((text) => {
    const v = new Float32Array(3);
    for (const word of VOCAB) if (text.toLowerCase().includes(word)) v[CONCEPT[word]!] += 1;
    if (v.every((x) => x === 0)) v[0] = 0.01;
    return v;
  }));
}

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup(overrides: Partial<HybridSearchHost> = {}, files: Record<string, string> = {
  'pets/cats.md': '# Cats\nAll about the cat.',
  'pets/felines.md': '# Big felines\nLions and tigers.',
  'money/tax.md': '# Tax\nFiling the invoice.',
}) {
  const dir = mkdtempSync(join(tmpdir(), 'mindos-hybrid-'));
  dirs.push(dir);
  const embed = vi.fn(fakeEmbed);
  const bm25 = vi.fn(async (query: string) => Object.entries(files)
    .filter(([, text]) => text.toLowerCase().includes(query.toLowerCase()))
    .map(([path], i) => ({ path, snippet: `bm25:${path}`, score: 10 - i, occurrences: 1 })));
  const host: HybridSearchHost = {
    mindRoot: '/mind',
    bm25,
    listFiles: () => Object.keys(files),
    readText: (path) => { if (!(path in files)) throw new Error('ENOENT'); return files[path]!; },
    getConfig: () => ({ enabled: true, provider: 'api', baseUrl: 'http://e', apiKey: '', model: 'm1' }),
    embed: (_config, texts) => embed(texts),
    persistPath: join(dir, 'embedding-index.json'),
    ...overrides,
  };
  return { hybrid: createHybridSearch(host), host, embed, bm25, files, dir };
}

describe('hybrid search', () => {
  it('is plain BM25 with no index work when embeddings are off', async () => {
    const { hybrid, embed } = setup({ getConfig: () => null });
    const results = await hybrid.search('cat');
    expect(results.map((r) => r.path)).toEqual(['pets/cats.md']);
    expect(embed).not.toHaveBeenCalled();
    expect(hybrid.status()).toEqual({ enabled: false, ready: false, building: false, docCount: 0 });
  });

  it('answers with BM25 while the index builds, starts one build, then fuses semantic matches', async () => {
    const { hybrid, embed } = setup();
    const first = hybrid.search('cat');
    const second = hybrid.search('cat');
    expect((await first).map((r) => r.path)).toEqual(['pets/cats.md']);
    await second;
    await hybrid.whenIdle();
    expect(embed).toHaveBeenCalledTimes(1);

    const fused = await hybrid.search('cat');
    expect(fused[0]).toMatchObject({ path: 'pets/cats.md', scoreKind: 'rank_fusion', semanticMatch: false });
    const semantic = fused.find((r) => r.path === 'pets/felines.md');
    expect(semantic).toMatchObject({ semanticMatch: true, snippet: 'Big felines: Lions and tigers.' });
    expect(semantic?.similarity).toBeGreaterThan(0.9);
    expect(hybrid.status()).toMatchObject({ enabled: true, ready: true, building: false, docCount: 3 });
  });

  it('rebuilds after the model changes, and falls back to BM25 on a dimension mismatch', async () => {
    let model = 'm1';
    let dims = 3;
    const { hybrid } = setup({
      getConfig: () => ({ enabled: true, provider: 'api', baseUrl: 'http://e', apiKey: '', model }),
      embed: async (_config, texts) => (await fakeEmbed(texts)).map((v) => (dims === 3 ? v : new Float32Array([...v, 0]))),
    });
    await hybrid.search('cat'); await hybrid.whenIdle();
    expect((await hybrid.search('cat')).some((r) => r.semanticMatch)).toBe(true);

    // Query embedded with another model's dimensions: no semantic hits, BM25 still answers.
    dims = 4;
    expect((await hybrid.search('cat')).map((r) => r.path)).toEqual(['pets/cats.md']);

    model = 'm2';
    await hybrid.search('cat'); await hybrid.whenIdle();
    expect((await hybrid.search('cat')).some((r) => r.semanticMatch)).toBe(true);
  });

  it('never fails a search when the embedding service does', async () => {
    const { hybrid } = setup({ embed: async () => { throw new Error('503'); } });
    await hybrid.search('cat'); await hybrid.whenIdle();
    expect((await hybrid.search('cat')).map((r) => r.path)).toEqual(['pets/cats.md']);
  });

  it('keeps the index current as files change, re-embedding only changed content', async () => {
    const { hybrid, embed, files } = setup();
    await hybrid.search('cat'); await hybrid.whenIdle();
    embed.mockClear();

    await hybrid.updateFile('pets/cats.md');
    expect(embed).not.toHaveBeenCalled();
    files['notes/kitten.md'] = 'A tiny feline friend.';
    await hybrid.updateFile('notes/kitten.md');
    expect(embed).toHaveBeenCalledTimes(1);
    expect((await hybrid.search('cat')).map((r) => r.path)).toContain('notes/kitten.md');

    hybrid.removeFile('notes/kitten.md');
    expect((await hybrid.search('cat')).map((r) => r.path)).not.toContain('notes/kitten.md');
  });

  it('reuses an index persisted by an earlier run instead of re-embedding everything', async () => {
    const first = setup();
    await first.hybrid.search('cat'); await first.hybrid.whenIdle();
    const persisted = JSON.parse(readFileSync(first.host.persistPath!, 'utf-8'));
    expect(persisted).toMatchObject({ version: 1, builtForRoot: '/mind', docCount: 3 });

    const embed = vi.fn(fakeEmbed);
    const second = createHybridSearch({ ...first.host, embed: (_c, texts) => embed(texts) });
    const results = await second.search('cat');
    expect(results.some((r) => r.semanticMatch)).toBe(true);
    // Only the query itself is embedded; documents come from disk.
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]![0]).toEqual(['cat']);
  });

  it('ignores a persisted index built for another mind root', async () => {
    const first = setup();
    await first.hybrid.search('cat'); await first.hybrid.whenIdle();
    const other = createHybridSearch({ ...first.host, mindRoot: '/other' });
    expect((await other.search('cat')).some((r) => r.semanticMatch)).toBe(false);
  });

  it('skips ignored paths and non-text files', async () => {
    const { hybrid, embed } = setup({ isIgnored: (path) => path.startsWith('money/') }, {
      'pets/cats.md': 'cat', 'money/tax.md': 'tax invoice', 'data.json': '{"cat":1}',
    });
    await hybrid.search('cat'); await hybrid.whenIdle();
    expect(embed.mock.calls[0]![0]).toEqual(['pets/cats.md\ncat']);
  });

  it('writes the persisted index atomically', async () => {
    const { hybrid, host } = setup();
    writeFileSync(host.persistPath!, 'not json');
    await hybrid.search('cat'); await hybrid.whenIdle();
    expect(() => JSON.parse(readFileSync(host.persistPath!, 'utf-8'))).not.toThrow();
  });

  it('does not load a persisted index built by another model, and heals a legacy file that does not say', async () => {
    const first = setup();
    await first.hybrid.search('cat'); await first.hybrid.whenIdle();
    const file = first.host.persistPath!;
    const legacy = JSON.parse(readFileSync(file, 'utf-8'));
    expect(legacy.model).toBe('api:m1');

    // New model with other dimensions: the recorded model differs, so it rebuilds.
    const embed4 = async (_c: unknown, texts: string[]) => (await fakeEmbed(texts)).map((v) => new Float32Array([...v, 0]));
    const switched = createHybridSearch({ ...first.host, getConfig: () => ({ enabled: true, provider: 'api', baseUrl: 'http://e', apiKey: '', model: 'm2' }), embed: embed4 });
    await switched.search('cat'); await switched.whenIdle();
    expect((await switched.search('cat')).some((r) => r.semanticMatch)).toBe(true);

    // A file from before the model was recorded: loads, the query reveals the
    // mismatch, and the index rebuilds instead of silently returning nothing.
    delete legacy.model;
    writeFileSync(file, JSON.stringify(legacy));
    const healed = createHybridSearch({ ...first.host, getConfig: () => ({ enabled: true, provider: 'api', baseUrl: 'http://e', apiKey: '', model: 'm2' }), embed: embed4 });
    expect((await healed.search('cat')).some((r) => r.semanticMatch)).toBe(false);
    await healed.whenIdle();
    expect((await healed.search('cat')).some((r) => r.semanticMatch)).toBe(true);
  });

  it('refreshes in the background when the host reports a new content version, re-embedding only what changed', async () => {
    let version = 1;
    const { hybrid, embed, files } = setup({ getVersion: () => version });
    await hybrid.search('cat'); await hybrid.whenIdle();
    await hybrid.search('cat');
    embed.mockClear();

    files['notes/kitten.md'] = 'A tiny feline friend.';
    version = 2;
    // This search still answers from the current index; the refresh runs behind it.
    await hybrid.search('cat');
    await hybrid.whenIdle();
    expect(embed.mock.calls.filter(([texts]) => texts.length === 1 && texts[0] !== 'cat').map(([texts]) => texts[0]))
      .toEqual(['notes/kitten.md\nA tiny feline friend.']);
    expect((await hybrid.search('cat')).map((r) => r.path)).toContain('notes/kitten.md');
  });
});
