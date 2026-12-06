import { getMindosApiKeyFromEnv, MINDOS_PROVIDER_PRESETS } from '@geminilight/mindos/provider-presets';

type KnownProvider = string;

/**
 * MindOS-supported provider IDs.
 *
 * Most map 1:1 to pi-ai KnownProvider. The exception is `deepseek`,
 * which pi-ai doesn't have — we treat it as OpenAI-compatible with
 * a custom baseUrl.
 */
export type ProviderId =
  | 'anthropic' | 'openai' | 'google' | 'groq'
  | 'xai' | 'openrouter' | 'requesty' | 'martllm' | 'mistral' | 'deepseek'
  | 'zai' | 'zai-cn' | 'kimi-coding'
  | 'cerebras' | 'minimax' | 'minimax-cn' | 'huggingface'
  | 'ollama' | 'lm-studio' | 'vllm';

/**
 * UI/UX metadata for each provider.
 * Technical details (baseUrl, api protocol, auth, compat) are
 * delegated to pi-ai's model registry — we only store what pi-ai
 * doesn't provide.
 */
/** What the UI table defines per provider; `ProviderPreset` adds the fields core owns. */
type ProviderUiPreset = Omit<ProviderPreset, 'defaultModel' | 'registryModels' | 'supportsListModels' | 'apiKeyFallback'>;

export interface ProviderPreset {
  id: ProviderId;
  name: string;
  nameZh: string;
  shortLabel: string; // 3-8 char label for capsule display (e.g., 'Claude', 'GPT', 'GLM-CN')
  description?: string; // Helper text for settings (e.g., "China region version")
  descriptionZh?: string; // Chinese helper text
  defaultModel: string;
  /** Curated ordinary model choices, in recommended order. Saved IDs remain valid. */
  registryModels?: string[];
  /** If ProviderId differs from pi-ai's KnownProvider (e.g. deepseek → openai) */
  piProviderOverride?: KnownProvider;
  /** DeepSeek/Ollama need a fixed baseUrl since they're not native pi-ai providers */
  fixedBaseUrl?: string;
  /** Dummy API key for providers that don't require auth (e.g. local Ollama) */
  apiKeyFallback?: string;
  supportsBaseUrl: boolean;
  supportsThinking: boolean;
  supportsListModels: boolean;
  signupUrl?: string;
  category: 'primary' | 'local' | 'more';
}

const PROVIDER_UI: Record<ProviderId, ProviderUiPreset> = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    nameZh: 'Anthropic',
    shortLabel: 'Anthropic',
    supportsBaseUrl: true,
    supportsThinking: true,
    signupUrl: 'https://console.anthropic.com/settings/keys',
    category: 'primary',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    nameZh: 'OpenAI',
    shortLabel: 'OpenAI',
    supportsBaseUrl: true,
    supportsThinking: true,
    signupUrl: 'https://platform.openai.com/api-keys',
    category: 'primary',
  },
  google: {
    id: 'google',
    name: 'Google Gemini',
    nameZh: 'Google Gemini',
    shortLabel: 'Gemini',
    supportsBaseUrl: false,
    supportsThinking: true,
    signupUrl: 'https://aistudio.google.com/apikey',
    category: 'primary',
  },
  groq: {
    id: 'groq',
    name: 'Groq',
    nameZh: 'Groq',
    shortLabel: 'Groq',
    supportsBaseUrl: false,
    supportsThinking: false,
    signupUrl: 'https://console.groq.com/keys',
    category: 'more',
  },
  xai: {
    id: 'xai',
    name: 'xAI (Grok)',
    nameZh: 'xAI (Grok)',
    shortLabel: 'xAI',
    supportsBaseUrl: false,
    supportsThinking: false,
    category: 'more',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    nameZh: 'OpenRouter',
    shortLabel: 'OpenRouter',
    supportsBaseUrl: false,
    supportsThinking: false,
    category: 'more',
  },
  requesty: {
    id: 'requesty',
    name: 'Requesty',
    nameZh: 'Requesty',
    shortLabel: 'Requesty',
    piProviderOverride: 'openai' as KnownProvider,
    fixedBaseUrl: 'https://router.requesty.ai/v1',
    supportsBaseUrl: true,
    supportsThinking: false,
    signupUrl: 'https://app.requesty.ai/api-keys',
    category: 'more',
  },
  martllm: {
    id: 'martllm',
    name: 'MartLLM',
    nameZh: 'MartLLM',
    shortLabel: 'MartLLM',
    defaultModel: 'deepseek/deepseek-v4.1-flash',
    piProviderOverride: 'openai' as KnownProvider,
    fixedBaseUrl: 'https://api.martllm.com/v1',
    supportsBaseUrl: true,
    supportsThinking: false,
    supportsListModels: true,
    signupUrl: 'https://martllm.com/signup',
    category: 'more',
  },
  mistral: {
    id: 'mistral',
    name: 'Mistral',
    nameZh: 'Mistral',
    shortLabel: 'Mistral',
    supportsBaseUrl: false,
    supportsThinking: false,
    category: 'more',
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    nameZh: 'DeepSeek',
    shortLabel: 'DeepSeek',
    fixedBaseUrl: 'https://api.deepseek.com/v1',
    supportsBaseUrl: true,
    supportsThinking: true,
    signupUrl: 'https://platform.deepseek.com/api_keys',
    category: 'primary',
  },
  zai: {
    id: 'zai',
    name: 'ZhipuAI (GLM)',
    nameZh: '智谱 AI (GLM 国际版)',
    shortLabel: '智谱GLM',
    supportsBaseUrl: false,
    supportsThinking: true,
    category: 'more',
  },
  'zai-cn': {
    id: 'zai-cn',
    name: 'ZhipuAI (GLM China)',
    nameZh: '智谱 AI (GLM 国内版)',
    shortLabel: '智谱GLM-CN',
    description: 'China region version',
    descriptionZh: '中国区版本',
    piProviderOverride: 'zai-coding-cn' as KnownProvider,
    fixedBaseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    supportsBaseUrl: false,
    supportsThinking: true,
    signupUrl: 'https://open.bigmodel.cn/',
    category: 'more',
  },
  'kimi-coding': {
    id: 'kimi-coding',
    name: 'Kimi',
    nameZh: 'Kimi',
    shortLabel: 'Kimi',
    supportsBaseUrl: false,
    supportsThinking: true,
    category: 'primary',
  },
  cerebras: {
    id: 'cerebras',
    name: 'Cerebras',
    nameZh: 'Cerebras',
    shortLabel: 'Cerebras',
    supportsBaseUrl: false,
    supportsThinking: false,
    category: 'more',
  },
  minimax: {
    id: 'minimax',
    name: 'MiniMax',
    nameZh: 'MiniMax (国际版)',
    shortLabel: 'MiniMax',
    supportsBaseUrl: false,
    supportsThinking: true,
    category: 'more',
  },
  'minimax-cn': {
    id: 'minimax-cn',
    name: 'MiniMax (China)',
    nameZh: 'MiniMax (国内版)',
    shortLabel: 'MiniMax-CN',
    description: 'China region version',
    descriptionZh: '中国区版本',
    supportsBaseUrl: false,
    supportsThinking: true,
    category: 'more',
  },
  huggingface: {
    id: 'huggingface',
    name: 'Hugging Face',
    nameZh: 'Hugging Face',
    shortLabel: 'HuggingFace',
    supportsBaseUrl: false,
    supportsThinking: true,
    category: 'more',
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama',
    nameZh: 'Ollama (本地)',
    shortLabel: 'Ollama',
    description: 'Local server (requires setup)',
    descriptionZh: '本地服务器 (需要本地部署)',
    piProviderOverride: 'openai' as KnownProvider,
    fixedBaseUrl: 'http://localhost:11434/v1',
    supportsBaseUrl: true,
    supportsThinking: false,
    signupUrl: 'https://ollama.com/download',
    category: 'local',
  },
  'lm-studio': {
    id: 'lm-studio',
    name: 'LM Studio',
    nameZh: 'LM Studio (本地)',
    shortLabel: 'LM Studio',
    description: 'Local OpenAI-compatible server',
    descriptionZh: '本地 OpenAI 兼容服务',
    piProviderOverride: 'openai' as KnownProvider,
    fixedBaseUrl: 'http://localhost:1234/v1',
    supportsBaseUrl: true,
    supportsThinking: false,
    signupUrl: 'https://lmstudio.ai/',
    category: 'local',
  },
  vllm: {
    id: 'vllm',
    name: 'vLLM',
    nameZh: 'vLLM (本地)',
    shortLabel: 'vLLM',
    description: 'Local OpenAI-compatible server',
    descriptionZh: '本地 OpenAI 兼容服务',
    piProviderOverride: 'openai' as KnownProvider,
    fixedBaseUrl: 'http://localhost:8000/v1',
    supportsBaseUrl: true,
    supportsThinking: false,
    signupUrl: 'https://docs.vllm.ai/',
    category: 'local',
  },
};

/**
 * Model defaults, the curated model list, model listing support and the
 * keyless placeholder key come from core's provider table; this file adds
 * only what the UI needs (labels, categories, sign-up links, capability flags).
 */
export const PROVIDER_PRESETS = Object.fromEntries(
  (Object.keys(PROVIDER_UI) as ProviderId[]).map((id) => {
    const core = MINDOS_PROVIDER_PRESETS[id];
    if (!core) throw new Error(`Provider ${id} is missing from core's provider table`);
    return [id, {
      ...PROVIDER_UI[id],
      defaultModel: core.defaultModel,
      supportsListModels: core.supportsListModels,
      ...(core.registryModels ? { registryModels: core.registryModels } : {}),
      ...(core.apiKeyFallback ? { apiKeyFallback: core.apiKeyFallback } : {}),
    } satisfies ProviderPreset];
  }),
) as Record<ProviderId, ProviderPreset>;

export const ALL_PROVIDER_IDS = Object.keys(PROVIDER_PRESETS) as ProviderId[];

export function isProviderId(s: string): s is ProviderId {
  return s in PROVIDER_PRESETS;
}

export function getPreset(id: ProviderId): ProviderPreset {
  return PROVIDER_PRESETS[id] ?? PROVIDER_PRESETS.anthropic;
}

export function groupedProviders(): { primary: ProviderId[]; local: ProviderId[]; more: ProviderId[] } {
  const primary: ProviderId[] = [];
  const local: ProviderId[] = [];
  const more: ProviderId[] = [];
  for (const id of ALL_PROVIDER_IDS) {
    const category = PROVIDER_PRESETS[id].category;
    if (category === 'primary') primary.push(id);
    else if (category === 'local') local.push(id);
    else more.push(id);
  }
  local.sort((a, b) => PROVIDER_PRESETS[a].name.localeCompare(PROVIDER_PRESETS[b].name));
  more.sort((a, b) => PROVIDER_PRESETS[a].name.localeCompare(PROVIDER_PRESETS[b].name));
  return { primary, local, more };
}

// ---------------------------------------------------------------------------
// Helpers that delegate to pi-ai — single source of truth for technical details
// ---------------------------------------------------------------------------

/** Map ProviderId to pi-ai's KnownProvider (handles deepseek → openai) */
export function toPiProvider(id: ProviderId): string {
  return PROVIDER_PRESETS[id].piProviderOverride ?? id;
}

/*
 * Env-var API keys, default HTTP endpoints and wire protocols come from core's
 * provider table (`@geminilight/mindos/provider-presets`), the one the Product
 * Server reads, so both hosts resolve the same config the same way. They used
 * to be read through pi-ai functions pi-ai 1.5 no longer has, which left every
 * env key unread and every default endpoint empty.
 */

function corePreset(id: ProviderId) {
  return MINDOS_PROVIDER_PRESETS[id];
}

/** The primary env var for a provider's API key (UI hint); undefined for keyless local providers. */
export function getApiKeyEnvVar(id: ProviderId): string | undefined {
  return corePreset(id)?.envKeys[0];
}

/** The API key from the first of the provider's env vars that is set. */
export function getApiKeyFromEnv(id: ProviderId): string | undefined {
  return getMindosApiKeyFromEnv(id) || undefined;
}

/**
 * The provider's default HTTP API base (with its version segment, e.g.
 * `https://api.groq.com/openai/v1`), for UI placeholders and direct HTTP calls
 * that append their own path. Not an SDK base: model construction takes that
 * from the pi-ai catalog (`model.ts`).
 */
export function getDefaultBaseUrl(id: ProviderId): string {
  return PROVIDER_PRESETS[id].fixedBaseUrl ?? corePreset(id)?.defaultBaseUrl ?? '';
}

/** The wire protocol MindOS speaks to a provider (openai-completions, anthropic-messages, gemini …). */
export function getDefaultApi(id: ProviderId): string {
  return corePreset(id)?.apiType ?? 'openai-completions';
}

export function getProviderApiType(id: ProviderId): string {
  return getDefaultApi(id);
}

/**
 * Build endpoint candidates for compatible providers.
 *
 * We do not assume whether the user-supplied baseUrl already includes a version
 * prefix. For OpenAI- and Anthropic-compatible gateways we try both forms:
 *   1. base + path
 *   2. base + /v1 + path (if base does not already appear to contain a /vN segment)
 *
 * IMPORTANT: the /vN detection below is heuristic, not semantic. Some providers
 * (such as GLM's .../v4 path) use version-looking segments as part of their API
 * base path. We intentionally prefer preserving user/provider paths over forcing
 * another /v1 segment, because mutating a valid custom path is worse than trying
 * a conservative fallback.
 */
export function buildCompatEndpointCandidates(baseUrl: string, path: string, apiType: string): string[] {
  const base = baseUrl.replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const hasVersionPrefix = /\/v\d+(?:$|\/)/.test(base);
  const candidates = new Set<string>();

  candidates.add(`${base}${cleanPath}`);

  if (!hasVersionPrefix && (
    apiType === 'openai-completions'
    || apiType === 'openai-responses'
    || apiType === 'anthropic-messages'
  )) {
    candidates.add(`${base}/v1${cleanPath}`);
  }

  return Array.from(candidates);
}
