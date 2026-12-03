import { describe, expect, it } from 'vitest';
import {
  MINDOS_PROVIDER_PRESETS,
  normalizeMindosProvider,
  replaceRetiredModelId,
  resolveMindosProviderConfig,
} from './provider-settings.js';

/**
 * DeepSeek retired `deepseek-chat` and `deepseek-reasoner` on 2026-07-24;
 * requests naming them fail. MindOS defaulted to `deepseek-chat`, so saved
 * configs carry it. They resolve to the current model instead of failing.
 */

describe('retired model ids', () => {
  it('defaults DeepSeek to a model the API still serves', () => {
    expect(MINDOS_PROVIDER_PRESETS.deepseek!.defaultModel).toBe('deepseek-flash');
  });

  it.each([
    ['deepseek', 'deepseek-chat', 'deepseek-flash'],
    ['deepseek', 'deepseek-reasoner', 'deepseek-flash'],
    ['deepseek', ' deepseek-chat ', 'deepseek-flash'],
    ['deepseek', 'deepseek-v4-pro', 'deepseek-v4-pro'],
    // Only DeepSeek's own API retired them; gateways may still route the name.
    ['openrouter', 'deepseek-chat', 'deepseek-chat'],
    ['deepseek', '', ''],
  ])('%s %j → %j', (protocol, model, expected) => {
    expect(replaceRetiredModelId(protocol, model)).toBe(expected);
  });

  it('applies to saved provider entries and to the resolved agent config', () => {
    const saved = { id: 'p_deepseek1', name: 'DeepSeek', protocol: 'deepseek', apiKey: 'k', model: 'deepseek-chat', baseUrl: '' };
    expect(normalizeMindosProvider(saved)?.model).toBe('deepseek-flash');
    expect(resolveMindosProviderConfig({ ai: { activeProvider: 'p_deepseek1', providers: [saved] } }, undefined, {}).model).toBe('deepseek-flash');
  });
});
