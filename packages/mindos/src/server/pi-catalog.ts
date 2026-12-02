import { nativeImport } from '../foundation/native-import.js';
import { MINDOS_PI_PROVIDER_ALIASES } from './provider-settings.js';

type PiProvidersModule = typeof import('@earendil-works/pi-ai/providers/all');

/** Model IDs pi-ai's catalog lists for a MindOS provider; empty when pi-ai cannot load. */
async function loadPiProviders(): Promise<PiProvidersModule> {
  try {
    return await nativeImport<PiProvidersModule>('@earendil-works/pi-ai/providers/all');
  } catch {
    // vitest's module VM rejects Function-constructed imports; a plain import works there.
    return import('@earendil-works/pi-ai/providers/all');
  }
}

export async function listPiCatalogModelIds(provider: string): Promise<string[]> {
  try {
    const providers = await loadPiProviders();
    const models = providers.builtinModels().getModels(MINDOS_PI_PROVIDER_ALIASES[provider] ?? provider);
    return models.map((model) => model.id).filter(Boolean).sort();
  } catch {
    return [];
  }
}
