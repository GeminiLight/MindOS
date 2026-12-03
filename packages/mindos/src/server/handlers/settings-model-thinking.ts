import { nativeImport } from '../../foundation/native-import.js';
import {
  clampMindosThinkingLevel,
  isMindosThinkingLevel,
  type MindosThinkingLevel,
} from '../../agent/mindos-pi/thinking.js';
import {
  findMindosProvider,
  isMindosProviderEntryId,
  isMindosProviderId,
  MINDOS_PI_PROVIDER_ALIASES,
  resolveMindosProviderConfig,
} from '../provider-settings.js';
import { json, type MindosServerResponse } from '../response.js';

export type SettingsModelThinkingProviderEntry = {
  id?: string;
  protocol: string;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
};

export type SettingsModelThinkingModelInput = {
  provider: string;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  providerEntry?: SettingsModelThinkingProviderEntry;
};

export type SettingsModelThinkingSettings = {
  ai?: { activeProvider?: string; providers?: unknown[] };
  agent?: { enableThinking?: boolean; thinkingLevel?: unknown };
};

/**
 * Everything the thinking-level probe needs. The Product Server defaults use
 * the product provider settings and pi's built-in catalog; the Web host
 * injects its own settings store and model resolver (custom capabilities,
 * endpoint compat) so the picker shows what its agent will actually run.
 */
export type SettingsModelThinkingServices = {
  readSettings(): SettingsModelThinkingSettings;
  isProviderId(value: string): boolean;
  isProviderEntryId(value: string): boolean;
  findProvider(providers: unknown[], id: string): SettingsModelThinkingProviderEntry | undefined;
  effectiveAiConfig(provider: string): {
    provider: string;
    apiKey?: string;
    model?: string;
    baseUrl?: string;
    providerEntry?: SettingsModelThinkingProviderEntry;
  };
  resolveModel(input: SettingsModelThinkingModelInput): Promise<{ model: unknown; modelName: string }>;
  getSupportedThinkingLevels(model: unknown): Promise<readonly string[]> | readonly string[];
};

export type SettingsModelThinkingPayload =
  | {
    ok: true;
    provider: string;
    model: string;
    reasoning: boolean;
    defaultLevel: MindosThinkingLevel;
    levels: MindosThinkingLevel[];
  }
  | { ok: false; error: string };

function jsonError(error: string, status = 400): MindosServerResponse<SettingsModelThinkingPayload> {
  return json({ ok: false, error }, { status });
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * `POST /api/settings/model-thinking`: which thinking (effort) levels the
 * selected provider/model supports, and the configured default clamped to
 * them. Never echoes credentials. `body` is `undefined` for invalid JSON.
 */
export async function handleSettingsModelThinkingPost(
  body: unknown,
  services: SettingsModelThinkingServices,
): Promise<MindosServerResponse<SettingsModelThinkingPayload>> {
  if (body === undefined) return jsonError('Invalid JSON body');
  const request = body && typeof body === 'object' ? body as { provider?: unknown; model?: unknown } : {};

  const settings = services.readSettings();
  const providerSelection = trimmedString(request.provider) ?? settings.ai?.activeProvider;
  if (!providerSelection) return jsonError('Provider not found');

  const requestedModel = trimmedString(request.model);
  let input: SettingsModelThinkingModelInput;
  if (services.isProviderEntryId(providerSelection)) {
    const entry = services.findProvider(settings.ai?.providers ?? [], providerSelection);
    if (!entry) return jsonError('Provider not found');
    input = {
      provider: entry.protocol,
      apiKey: entry.apiKey,
      model: requestedModel ?? entry.model,
      baseUrl: entry.baseUrl,
      providerEntry: entry,
    };
  } else if (services.isProviderId(providerSelection)) {
    const configured = services.effectiveAiConfig(providerSelection);
    input = {
      provider: providerSelection,
      apiKey: configured.apiKey,
      model: requestedModel ?? configured.model,
      baseUrl: configured.baseUrl,
      providerEntry: configured.providerEntry,
    };
  } else {
    return jsonError('Provider not found');
  }

  try {
    const resolved = await services.resolveModel(input);
    const levels = (await services.getSupportedThinkingLevels(resolved.model)).filter(isMindosThinkingLevel);
    const legacyDefault: MindosThinkingLevel = settings.agent?.enableThinking ? 'medium' : 'off';
    const requestedDefault = isMindosThinkingLevel(settings.agent?.thinkingLevel)
      ? settings.agent.thinkingLevel
      : legacyDefault;
    return json({
      ok: true,
      provider: providerSelection,
      model: resolved.modelName,
      reasoning: levels.some((level) => level !== 'off'),
      defaultLevel: clampMindosThinkingLevel(requestedDefault, levels),
      levels,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return jsonError(message || 'Unable to resolve model thinking support', 500);
  }
}

type PiAiModule = typeof import('@earendil-works/pi-ai');
type PiProvidersModule = typeof import('@earendil-works/pi-ai/providers/all');

/** Product Server defaults: product provider settings, pi's built-in catalog, a non-reasoning stand-in for unlisted models. */
export function createDefaultSettingsModelThinkingServices(
  readSettings: () => SettingsModelThinkingSettings,
): SettingsModelThinkingServices {
  return {
    readSettings,
    isProviderId: isMindosProviderId,
    isProviderEntryId: isMindosProviderEntryId,
    findProvider: (providers, id) => findMindosProvider(providers, id),
    effectiveAiConfig: (provider) => resolveMindosProviderConfig(readSettings(), provider, process.env),
    resolveModel: async ({ provider, model }) => {
      const modelName = model ?? '';
      if (!modelName) throw new Error(`No model configured for provider ${provider}.`);
      const providers = await nativeImport<PiProvidersModule>('@earendil-works/pi-ai/providers/all');
      const runtimeProvider = MINDOS_PI_PROVIDER_ALIASES[provider] ?? provider;
      const builtin = providers.builtinModels().getModel(runtimeProvider as never, modelName as never) as unknown;
      // An unlisted model id carries no reasoning metadata; the picker then offers only `off`.
      return { model: builtin ?? { id: modelName, name: modelName, provider: runtimeProvider, reasoning: false }, modelName };
    },
    getSupportedThinkingLevels: async (model) => {
      const pi = await nativeImport<PiAiModule>('@earendil-works/pi-ai');
      return pi.getSupportedThinkingLevels(model as never);
    },
  };
}
