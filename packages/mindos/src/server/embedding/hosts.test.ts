import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultMindosHttpServices } from '../services.js';
import { createStandaloneAutomationKbHost } from '../automations/standalone-kb-host.js';

/**
 * npm and Desktop installs run the Product Server, and automations run the
 * standalone KB host. Both used to serve keyword search only, even with
 * semantic search turned on in Settings, and reported embeddings as off.
 */

const VOCAB: Array<[string, number]> = [['cat', 0], ['feline', 0], ['tax', 1], ['invoice', 1]];
function vectorFor(text: string): number[] {
  const v = [0.01, 0];
  for (const [word, dim] of VOCAB) if (text.toLowerCase().includes(word)) v[dim]! += 1;
  return v;
}

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function library() {
  const home = mkdtempSync(join(tmpdir(), 'mindos-embed-home-'));
  dirs.push(home);
  const mindRoot = join(home, 'mind');
  mkdirSync(join(mindRoot, 'pets'), { recursive: true });
  writeFileSync(join(mindRoot, 'pets', 'cats.md'), '# Cats\nAll about the cat.');
  writeFileSync(join(mindRoot, 'pets', 'lions.md'), '# Big felines\nLions and tigers.');
  writeFileSync(join(mindRoot, 'tax.md'), '# Tax\nFiling the invoice.');
  const embedding = { enabled: true, provider: 'api', baseUrl: 'http://embeddings.test/v1', apiKey: 'k', model: 'fake' };
  const fetchMock = vi.fn(async (url: string, init: { body: string }) => {
    expect(url).toBe('http://embeddings.test/v1/embeddings');
    const { input } = JSON.parse(init.body) as { input: string[] };
    return new Response(JSON.stringify({ model: 'fake', data: input.map((text, index) => ({ index, embedding: vectorFor(text) })) }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { home, mindRoot, embedding, fetchMock };
}

async function untilSemantic(search: () => Promise<Array<{ path: string; semanticMatch?: boolean }>>) {
  for (let i = 0; i < 50; i++) {
    const results = await search();
    if (results.some((r) => r.semanticMatch)) return results;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return search();
}

describe('semantic search on the Product Server', () => {
  it('finds notes keywords miss once embeddings are on, and reports the real status', async () => {
    const { home, mindRoot, embedding, fetchMock } = library();
    const services = createDefaultMindosHttpServices({ homeDir: home, readSettings: () => ({ mindRoot, embedding }) });
    try {
      const results = await untilSemantic(() => services.search('cat', {}) as Promise<Array<{ path: string; semanticMatch?: boolean }>>);
      expect(results.map((r) => r.path)).toEqual(expect.arrayContaining(['pets/cats.md', 'pets/lions.md']));
      expect(results.find((r) => r.path === 'pets/lions.md')).toMatchObject({ semanticMatch: true });
      expect(fetchMock).toHaveBeenCalled();

      const status = services.embedding?.getEmbeddingStatus?.();
      expect(status).toMatchObject({ enabled: true, ready: true, docCount: 3 });
      expect(services.settings?.getEmbeddingStatus?.()).toEqual(status);
    } finally {
      services.dispose?.();
    }
  });

  it('stays keyword-only, with no embedding calls, when embeddings are off', async () => {
    const { home, mindRoot, fetchMock } = library();
    const services = createDefaultMindosHttpServices({ homeDir: home, readSettings: () => ({ mindRoot }) });
    try {
      const results = await services.search('cat', {}) as Array<{ path: string }>;
      expect(results.map((r) => r.path)).toEqual(['pets/cats.md']);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(services.embedding?.getEmbeddingStatus?.()).toMatchObject({ enabled: false });
    } finally {
      services.dispose?.();
    }
  });
});

describe('semantic search for automations', () => {
  it('lets an unattended agent find notes keywords miss', async () => {
    const { home, mindRoot, embedding } = library();
    const host = createStandaloneAutomationKbHost({ mindRoot, homeDir: home, settings: { mindRoot, embedding } });
    const results = await untilSemantic(() => host.hybridSearch(mindRoot, 'cat') as Promise<Array<{ path: string; semanticMatch?: boolean }>>);
    expect(results.map((r) => r.path)).toContain('pets/lions.md');
  });
});
