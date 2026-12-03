import { createStudyModelServices, type StudyAiConfig } from '@geminilight/mindos/server';
import { effectiveAiConfig } from '@/lib/settings';
import { getDefaultBaseUrl } from '@/lib/agent/providers';

/**
 * The Web host's provider configuration for the shared isolated study runtime
 * (`createStudyModelServices` in the product server). Only the resolver is
 * Web-specific: it reads the Web settings store, as the rest of the Web host does.
 */
export function webStudyAiConfig(provider?: string): StudyAiConfig {
  const config = effectiveAiConfig(provider);
  return {
    provider: config.provider,
    model: config.model,
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    defaultBaseUrl: getDefaultBaseUrl(config.provider),
    ...(config.providerEntry?.temperature !== undefined ? { temperature: config.providerEntry.temperature } : {}),
    ...(config.providerEntry?.studyMaxOutputTokens !== undefined ? { studyMaxOutputTokens: config.providerEntry.studyMaxOutputTokens } : {}),
  };
}

export const webStudyModel = createStudyModelServices(webStudyAiConfig);

/** Local configuration comparison only; does not claim a successful provider run. */
export const studyExecutionReadiness: typeof webStudyModel.studyExecutionReadiness = (protocol) => webStudyModel.studyExecutionReadiness(protocol);
