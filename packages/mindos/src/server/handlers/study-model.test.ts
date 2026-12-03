import { afterEach, expect, it, vi } from 'vitest';
import type { MindosRuntimeSettings } from '../runtime.js';
import { createRuntimeStudyAiConfigResolver, createStudyModelServices } from './study-model.js';

// Ported from packages/web/__tests__/method-comparison-executor.test.ts when the
// isolated executor moved into core; the Web host now supplies only a resolver.

const config = { provider: 'ollama', model: 'qa', apiKey: '', baseUrl: 'http://localhost:9/v1', defaultBaseUrl: '' };
const model = createStudyModelServices(() => config);
const input = {
  runtime: { adapter: 'isolated-chat-v1' as const, provider: 'ollama', model: 'qa', endpoint: 'http://localhost:9/v1/chat/completions', temperature: 0 as const, maxOutputTokens: 1024 as const, tools: [] as never[] },
  messages: [{ role: 'user' as const, content: 'Task' }],
};
afterEach(() => vi.unstubAllGlobals());

it('retains the provider response identity for comparisons without changing the study v1 result contract', async () => {
  const fetch = vi.fn(async () => Response.json({ id: 'provider-123', model: 'qa', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Output' } }] }));
  vi.stubGlobal('fetch', fetch);
  expect(await model.executeMethodComparison(input)).toEqual({ status: 'succeeded', output: 'Output', reportedModel: 'qa', responseId: 'provider-123' });
  expect(await model.executeStudyCoaching(input)).toEqual({ status: 'succeeded', output: 'Output', reportedModel: 'qa' });
  expect(JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ model: 'qa', messages: input.messages, stream: false, temperature: 0, max_tokens: 1024 });
});

it('does not accept a malformed response identifier or invent a missing one', async () => {
  const response = (id?: unknown) => Response.json({ id, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Output' } }] });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(12)).mockResolvedValueOnce(response()));
  expect(await model.executeMethodComparison(input)).toEqual({ status: 'failed', failure: 'invalid-output' });
  expect(await model.executeMethodComparison(input)).toEqual({ status: 'succeeded', output: 'Output' });
});

it('refuses configuration drift and missing credentials without a request', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const patch of [{ provider: 'unknown' }, { model: 'other' }, { endpoint: 'https://other.example/chat/completions' }]) {
    expect(await model.executeStudyCoaching({ ...input, runtime: { ...input.runtime, ...patch } })).toEqual({ status: 'failed', failure: 'configuration' });
  }
  const keyless = createStudyModelServices(() => ({ ...config, provider: 'openai', baseUrl: 'https://api.example/v1' }));
  expect(keyless.currentComparisonRuntime()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it('resolves the Product Server provider, sampling temperature and study budget from runtime settings', () => {
  const settings = { ai: { activeProvider: 'p_one', providers: [{ id: 'p_one', name: 'One', protocol: 'openai', apiKey: 'sk', model: 'k3', baseUrl: 'https://example.test/v1', temperature: 1, studyMaxOutputTokens: 4096 }] } } as unknown as MindosRuntimeSettings;
  const runtime = createStudyModelServices(createRuntimeStudyAiConfigResolver(() => settings)).currentComparisonRuntime();
  expect(runtime).toEqual({ adapter: 'isolated-chat-v1', provider: 'openai', model: 'k3', endpoint: 'https://example.test/v1/chat/completions', temperature: 1, maxOutputTokens: 4096, tools: [] });
  const invalid = { ai: { activeProvider: 'p_one', providers: [{ id: 'p_one', name: 'One', protocol: 'openai', apiKey: 'sk', model: 'k3', baseUrl: 'https://example.test/v1', temperature: 7, studyMaxOutputTokens: 9 }] } } as unknown as MindosRuntimeSettings;
  expect(createStudyModelServices(createRuntimeStudyAiConfigResolver(() => invalid)).currentComparisonRuntime()).toMatchObject({ temperature: 0, maxOutputTokens: 1024 });
});
