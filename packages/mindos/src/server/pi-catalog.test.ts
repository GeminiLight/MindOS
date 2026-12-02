import { describe, expect, it } from 'vitest';
import { listPiCatalogModelIds } from './pi-catalog.js';

describe('listPiCatalogModelIds', () => {
  it('lists the catalog models of a provider, sorted', async () => {
    const ids = await listPiCatalogModelIds('anthropic');
    expect(ids.length).toBeGreaterThan(0);
    expect([...ids].sort()).toEqual(ids);
  });

  it('maps MindOS-only provider ids onto the pi-ai provider they speak', async () => {
    expect(await listPiCatalogModelIds('zai-cn')).toEqual(await listPiCatalogModelIds('zai'));
  });

  it('returns nothing for a provider the catalog does not know', async () => {
    expect(await listPiCatalogModelIds('no-such-provider')).toEqual([]);
  });
});
