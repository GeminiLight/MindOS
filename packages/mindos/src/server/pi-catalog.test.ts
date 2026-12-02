import { describe, expect, it } from 'vitest';
import { listPiCatalogModelIds } from './pi-catalog.js';

describe('listPiCatalogModelIds', () => {
  it('lists the catalog models of a provider, sorted', async () => {
    const ids = await listPiCatalogModelIds('anthropic');
    expect(ids.length).toBeGreaterThan(0);
    expect([...ids].sort()).toEqual(ids);
  });

  it('maps MindOS-only provider ids onto the pi-ai provider they speak', async () => {
    // China-region Z.ai lists its own catalog, not the international one.
    const china = await listPiCatalogModelIds('zai-cn');
    expect(china.length).toBeGreaterThan(0);
    expect(china).not.toEqual(await listPiCatalogModelIds('zai'));
  });

  it('returns nothing for a provider the catalog does not know', async () => {
    expect(await listPiCatalogModelIds('no-such-provider')).toEqual([]);
  });
});
