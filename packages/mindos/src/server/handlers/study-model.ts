import type { MethodComparisonRequest, StudyCoachingRequest } from '../../knowledge.js';
import { MINDOS_PROVIDER_PRESETS, resolveMindosProviderConfig } from '../provider-settings.js';
import type { MindosRuntimeSettings } from '../runtime.js';

/**
 * The isolated model runtime behind study coaching, longitudinal help and
 * method comparisons: one stateless OpenAI-compatible chat request to a frozen
 * provider / model / endpoint, with no tools, retrieval, retries or history.
 * Hosts differ only in how they read the active provider configuration, so
 * they pass a resolver and share everything else.
 */

/** Provider configuration as the host resolves it. Credentials never leave this module's executor. */
export type StudyAiConfig = {
  provider: string;
  model: string;
  apiKey: string;
  baseUrl: string;
  /** Preset base URL used when the provider entry leaves `baseUrl` empty. */
  defaultBaseUrl: string;
  temperature?: number;
  studyMaxOutputTokens?: number;
};

export type StudyAiConfigResolver = (provider?: string) => StudyAiConfig;

export type StudyExecutionResult =
  | { status: 'succeeded'; output: string; reportedModel?: string; responseId?: string }
  | { status: 'failed'; failure: 'provider' | 'configuration' | 'interrupted' | 'invalid-output' };

type ExpectedRuntime = { provider: string; model: string; endpoint?: string; temperature?: number };

export type StudyModelServices = {
  /** Public configuration of the active provider, or null when it cannot run an isolated comparison. */
  currentComparisonRuntime(): MethodComparisonRequest['runtime'] | null;
  /** Local configuration comparison only; does not claim a successful provider run. */
  studyExecutionReadiness(protocol: { execution?: unknown; conditions: { id: string; expectedRuntime: ExpectedRuntime }[] }): { conditionId: string; configured: boolean }[];
  executeStudyCoaching(input: StudyCoachingRequest, signal?: AbortSignal): Promise<StudyExecutionResult>;
  executeMethodComparison(input: StudyCoachingRequest, signal?: AbortSignal): Promise<StudyExecutionResult>;
};

const SUPPORTED = new Set(['openai', 'groq', 'xai', 'openrouter', 'requesty', 'mistral', 'deepseek', 'zai', 'zai-cn', 'kimi-coding', 'cerebras', 'minimax', 'minimax-cn', 'huggingface', 'ollama', 'lm-studio', 'vllm']);
const LOCAL = new Set(['ollama', 'lm-studio', 'vllm']);
const RESPONSE_LIMIT = 131072;

function chatEndpoint(config: StudyAiConfig): string {
  return (config.baseUrl || config.defaultBaseUrl).replace(/\/+$/, '') + '/chat/completions';
}

export function createStudyModelServices(
  resolveConfig: StudyAiConfigResolver,
  options: { fetch?: typeof fetch } = {},
): StudyModelServices {
  /** Returns credentials only to the executor below. Never serialize this result. */
  function configuredStudyRuntime(runtime: ExpectedRuntime): { endpoint: string; apiKey: string } | null {
    if (!SUPPORTED.has(runtime.provider)) return null;
    const config = resolveConfig(runtime.provider);
    const endpoint = chatEndpoint(config);
    if ((runtime.temperature ?? 0) !== (config.temperature ?? 0) || config.provider !== runtime.provider || config.model !== runtime.model
      || endpoint !== runtime.endpoint || (!LOCAL.has(config.provider) && !config.apiKey)) return null;
    return { endpoint, apiKey: config.apiKey };
  }

  async function executeIsolatedChat(input: StudyCoachingRequest, caller?: AbortSignal, captureIdentity = false): Promise<StudyExecutionResult> {
    const signal = AbortSignal.any([AbortSignal.timeout(90000), ...(caller ? [caller] : [])]);
    try {
      signal.throwIfAborted();
      const runtime = input.runtime;
      const config = configuredStudyRuntime(runtime);
      if (!config) return { status: 'failed', failure: 'configuration' };
      // Credentials are snapshotted once and sent only to the configured, frozen endpoint.
      const response = await (options.fetch ?? globalThis.fetch)(config.endpoint, {
        method: 'POST', redirect: 'error', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: 'Bearer ' + config.apiKey } : {}) },
        body: JSON.stringify({ model: runtime.model, messages: input.messages, stream: false, temperature: runtime.temperature, max_tokens: runtime.maxOutputTokens }),
      });
      if (!response.ok) { void response.body?.cancel().catch(() => {}); return { status: 'failed', failure: 'provider' }; }
      let data;
      try { data = JSON.parse(await boundedText(response, signal)); } catch { return { status: 'failed', failure: signal.aborted ? 'interrupted' : 'invalid-output' }; }
      const choice = data?.choices?.[0]; const message = choice?.message;
      if (!Array.isArray(data?.choices) || data.choices.length !== 1 || choice.finish_reason !== 'stop' || message?.role !== 'assistant'
        || message.tool_calls?.length || message.function_call || typeof message.content !== 'string' || !message.content.trim() || message.content.trim().length > 8000
        || (data.model !== undefined && (typeof data.model !== 'string' || !data.model.trim() || data.model.length > 200)))
        return { status: 'failed', failure: 'invalid-output' };
      if (captureIdentity && data.id !== undefined && (typeof data.id !== 'string' || !data.id.trim() || data.id.length > 200)) return { status: 'failed', failure: 'invalid-output' };
      return {
        status: 'succeeded',
        output: message.content.trim(),
        ...(typeof data.model === 'string' ? { reportedModel: data.model.trim() } : {}),
        ...(captureIdentity && typeof data.id === 'string' ? { responseId: data.id.trim() } : {}),
      };
    } catch { return { status: 'failed', failure: signal.aborted ? 'interrupted' : 'provider' }; }
  }

  return {
    currentComparisonRuntime() {
      try {
        const config = resolveConfig();
        const endpoint = chatEndpoint(config);
        const url = new URL(endpoint);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
        const runtime: MethodComparisonRequest['runtime'] = {
          adapter: 'isolated-chat-v1', provider: config.provider, model: config.model, endpoint,
          temperature: (config.temperature ?? 0) as MethodComparisonRequest['runtime']['temperature'],
          maxOutputTokens: (config.studyMaxOutputTokens ?? 1024) as MethodComparisonRequest['runtime']['maxOutputTokens'],
          tools: [],
        };
        return configuredStudyRuntime(runtime) ? runtime : null;
      } catch { return null; }
    },
    studyExecutionReadiness(protocol) {
      return protocol.execution ? protocol.conditions.map((condition) => {
        let configured = false;
        try { configured = !!configuredStudyRuntime(condition.expectedRuntime); } catch { /* Missing configuration remains unready. */ }
        return { conditionId: condition.id, configured };
      }) : [];
    },
    executeStudyCoaching: (input, signal) => executeIsolatedChat(input, signal),
    executeMethodComparison: (input, signal) => executeIsolatedChat(input, signal, true),
  };
}

async function boundedText(response: Response, signal: AbortSignal): Promise<string> {
  if (!response.body) throw Error('Empty body');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  const cancelled = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancelled, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > RESPONSE_LIMIT) { void reader.cancel().catch(() => {}); throw Error('Response too large'); }
      chunks.push(part.value);
    }
    signal.throwIfAborted();
    return Buffer.concat(chunks).toString('utf8');
  } finally { signal.removeEventListener('abort', cancelled); reader.releaseLock(); }
}

type RawProviderEntry = { id?: unknown; protocol?: unknown; temperature?: unknown; studyMaxOutputTokens?: unknown };

/**
 * Product Server resolver: the same provider selection as every other core
 * model call (`resolveMindosProviderConfig`), plus the per-entry sampling
 * fields the study runtime freezes (validated like the Web provider parser).
 */
export function createRuntimeStudyAiConfigResolver(readSettings: () => MindosRuntimeSettings): StudyAiConfigResolver {
  return (providerOverride) => {
    const settings = readSettings() as { ai?: { activeProvider?: string; providers?: unknown[] } };
    const config = resolveMindosProviderConfig(settings, providerOverride);
    const entry = selectedEntry(settings.ai, providerOverride);
    const temperature = entry?.temperature;
    const maxTokens = entry?.studyMaxOutputTokens;
    return {
      ...config,
      defaultBaseUrl: MINDOS_PROVIDER_PRESETS[config.provider]?.defaultBaseUrl ?? '',
      ...(typeof temperature === 'number' && Number.isFinite(temperature) && temperature >= 0 && temperature <= 2 ? { temperature } : {}),
      ...(typeof maxTokens === 'number' && Number.isInteger(maxTokens) && maxTokens >= 1024 && maxTokens <= 4096 ? { studyMaxOutputTokens: maxTokens } : {}),
    };
  };
}

function selectedEntry(ai: { activeProvider?: string; providers?: unknown[] } | undefined, providerOverride?: string): RawProviderEntry | undefined {
  const entries = (Array.isArray(ai?.providers) ? ai.providers : [])
    .filter((value): value is RawProviderEntry => !!value && typeof value === 'object' && !Array.isArray(value));
  const target = providerOverride || ai?.activeProvider || '';
  if (!target) return undefined;
  const byId = entries.find((entry) => entry.id === target);
  if (byId) return byId;
  const active = entries.find((entry) => entry.id === ai?.activeProvider);
  return active?.protocol === target ? active : entries.find((entry) => entry.protocol === target);
}
