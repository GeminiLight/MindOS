import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_PROVIDER_IDS,
  getApiKeyEnvVar,
  getApiKeyFromEnv,
  getDefaultApi,
  getDefaultBaseUrl,
  getProviderApiType,
} from '@/lib/agent/providers';

/**
 * Env-var API keys and default endpoints come from core's provider table, the
 * one the Product Server uses. They used to be looked up through pi-ai
 * functions that pi-ai 1.5 no longer has, so the Web host silently read no
 * key from ANTHROPIC_API_KEY and friends and built endpoints like
 * "/chat/completions" with no host.
 */

const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; });

describe('provider env keys and default endpoints', () => {
  it('reads API keys from the environment for every provider that has one', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    process.env.GROQ_API_KEY = 'gsk';
    process.env.GEMINI_API_KEY = 'gem';
    expect(getApiKeyFromEnv('anthropic')).toBe('sk-ant');
    expect(getApiKeyFromEnv('groq')).toBe('gsk');
    // Google accepts any of its documented env names.
    expect(getApiKeyFromEnv('google')).toBe('gem');
  });

  it('returns undefined, not an empty string, when no key is set', () => {
    delete process.env.MISTRAL_API_KEY;
    expect(getApiKeyFromEnv('mistral')).toBeUndefined();
    expect(getApiKeyFromEnv('ollama')).toBeUndefined();
  });

  it('names the primary env var', () => {
    expect(getApiKeyEnvVar('anthropic')).toBe('ANTHROPIC_API_KEY');
    expect(getApiKeyEnvVar('huggingface')).toBe('HF_TOKEN');
    expect(getApiKeyEnvVar('ollama')).toBeUndefined();
  });

  it('gives every hosted provider a real default endpoint', () => {
    for (const id of ALL_PROVIDER_IDS) {
      if (id === 'kimi-coding') continue; // Kimi's endpoint is configured by the user.
      expect(getDefaultBaseUrl(id), id).toMatch(/^https?:\/\/[^/]+/);
    }
    expect(getDefaultBaseUrl('groq')).toBe('https://api.groq.com/openai/v1');
  });

  it('reports the wire protocol', () => {
    expect(getProviderApiType('anthropic')).toBe('anthropic-messages');
    expect(getDefaultApi('google')).toBe('gemini');
    expect(getProviderApiType('ollama')).toBe('openai-completions');
  });
});

describe('saved provider entries', () => {
  it('store only a fixed endpoint, so a hosted provider keeps its own SDK base', async () => {
    const { getProviderDefaultBaseUrl } = await import('@/lib/ai-provider-settings');
    expect(getProviderDefaultBaseUrl('anthropic')).toBe('');
    expect(getProviderDefaultBaseUrl('google')).toBe('');
    expect(getProviderDefaultBaseUrl('ollama')).toBe('http://localhost:11434/v1');
  });
});

describe('preset fields shared with core', () => {
  it('match the Product Server table for every provider', async () => {
    const { PROVIDER_PRESETS } = await import('@/lib/agent/providers');
    const { MINDOS_PROVIDER_PRESETS } = await import('@geminilight/mindos/provider-presets');
    for (const id of ALL_PROVIDER_IDS) {
      const core = MINDOS_PROVIDER_PRESETS[id]!;
      expect(PROVIDER_PRESETS[id], id).toMatchObject({ defaultModel: core.defaultModel, supportsListModels: core.supportsListModels });
      expect(PROVIDER_PRESETS[id].registryModels, id).toEqual(core.registryModels);
    }
  });
});

describe('retired provider models', () => {
  it('reads a saved DeepSeek entry on the retired deepseek-chat as the current model', async () => {
    const { parseProviders } = await import('@/lib/custom-endpoints');
    const [entry] = parseProviders([{ id: 'p_deepseek1', name: 'DeepSeek', protocol: 'deepseek', apiKey: 'k', model: 'deepseek-chat', baseUrl: '' }]);
    expect(entry?.model).toBe('deepseek-flash');
  });
});
