import { describe, expect, it } from 'vitest';
import { MINDOS_PI_PROVIDER_ALIASES, MINDOS_PROVIDER_PRESETS } from './provider-settings.js';

/**
 * Every MindOS provider resolves to a pi-ai provider: its own id, or the one
 * MINDOS_PI_PROVIDER_ALIASES names. This fails when a pi-ai upgrade renames or
 * adds a provider, instead of letting the mapping go stale silently (pi-ai 1.7
 * added native `deepseek` and `zai-coding-cn` while MindOS still pointed them
 * at `openai` and the international `zai`).
 */

// OpenAI-compatible servers pi-ai has no catalog for: they run as `openai` with a fixed endpoint.
const OPENAI_COMPATIBLE = new Set(['requesty', 'ollama', 'lm-studio', 'vllm']);

describe('MindOS → pi-ai provider mapping', () => {
  it('points every catalogued provider at a provider pi-ai knows', async () => {
    const { builtinModels } = await import('@earendil-works/pi-ai/providers/all');
    const known = new Set(builtinModels().getProviders().map((provider) => (typeof provider === 'string' ? provider : provider.id)));
    const unknown = Object.keys(MINDOS_PROVIDER_PRESETS)
      .filter((id) => !OPENAI_COMPATIBLE.has(id))
      .map((id) => [id, MINDOS_PI_PROVIDER_ALIASES[id] ?? id] as const)
      .filter(([, target]) => !known.has(target));
    expect(unknown).toEqual([]);
  });

  it('maps the China-region Z.ai to its own catalog, not the international one', () => {
    expect(MINDOS_PI_PROVIDER_ALIASES['zai-cn']).toBe('zai-coding-cn');
    expect(MINDOS_PI_PROVIDER_ALIASES.deepseek).toBeUndefined();
  });
});
