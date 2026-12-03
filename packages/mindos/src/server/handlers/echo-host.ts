import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AiTaskRunner, type AiTaskModelClient, type AiTaskRunnerLike } from '../../knowledge/echo/ai-task.js';
import { ViewError } from '../../knowledge/views/types.js';
import { resolveMindosProviderConfig } from '../provider-settings.js';
import type { MindosRuntimeSettings } from '../runtime.js';
import type { MindosHttpServices } from '../services.js';
import { createStudyModelServices, createRuntimeStudyAiConfigResolver, type StudyModelServices } from './study-model.js';
import { createPageModel } from './views-page-model.js';

/**
 * Product Server defaults for the Echo host slots (`services.echo`). The Web
 * host injects its own runner, study runtime and CLI path; everything else is
 * shared.
 */

export const ECHO_MODEL_NOT_CONFIGURED = 'No AI model is configured. Open Settings → AI and configure a provider and model to generate Echo cards with AI.';

/**
 * A tool-free text completion over the active provider, reusing the views
 * page model client (`createPageModel`: same provider resolution, endpoint
 * rules, bounded response and secret-free errors). Its page-specific error
 * copy is replaced with Echo wording; the Echo generators record the message
 * and fall back to deterministic cards, so a missing model never fails a request.
 */
export function createRuntimeAiModelClient(readSettings: () => MindosRuntimeSettings, fetcher?: typeof fetch): AiTaskModelClient {
  return {
    async completeText({ messages, signal }) {
      const settings = readSettings();
      let model;
      try {
        model = createPageModel(settings, fetcher);
      } catch (error) {
        if (error instanceof ViewError && error.code === 'AI_NOT_CONFIGURED') throw new Error(ECHO_MODEL_NOT_CONFIGURED);
        throw error;
      }
      const system = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n');
      const prompt = messages.filter((message) => message.role !== 'system').map((message) => message.content).join('\n\n');
      try {
        const result = await model({ system, prompt, signal });
        const config = resolveMindosProviderConfig(settings as Parameters<typeof resolveMindosProviderConfig>[0]);
        return { text: result.text, model: { provider: config.provider, name: result.model ?? config.model } };
      } catch (error) {
        if (error instanceof ViewError && error.code === 'AI_NOT_CONFIGURED') throw new Error(ECHO_MODEL_NOT_CONFIGURED);
        if (error instanceof ViewError) throw new Error(error.message.replace(/ ?Your page is unchanged\.| Try a smaller adjustment\./g, ''));
        throw error;
      }
    },
  };
}

/** Whether `createRuntimeAiModelClient` can reach a model with these settings (no network call). */
export function isRuntimeAiModelConfigured(settings: MindosRuntimeSettings): boolean {
  try {
    createPageModel(settings);
    return true;
  } catch (error) {
    if (error instanceof ViewError && error.code === 'AI_NOT_CONFIGURED') return false;
    throw error;
  }
}

export function echoAiTaskRunner(services: MindosHttpServices): AiTaskRunnerLike {
  return services.echo?.createAiTaskRunner?.() ?? new AiTaskRunner(createRuntimeAiModelClient(() => services.readSettings()));
}

export function echoStudyModel(services: MindosHttpServices): StudyModelServices {
  const defaults = createStudyModelServices(createRuntimeStudyAiConfigResolver(() => services.readSettings()));
  return { ...defaults, ...(services.echo?.study ?? {}) };
}

/** `cli.js` of this package: `dist/server/handlers` → package root. Resolved lazily (bundled or jsdom hosts have no file URL). */
function packageCliPath(): string {
  try {
    return fileURLToPath(new URL('../../../bin/cli.js', import.meta.url));
  } catch {
    return 'mindos';
  }
}

export function echoMindosCliPath(services: MindosHttpServices): string {
  const injected = services.echo?.mindosCliPath?.();
  if (injected) return injected;
  if (process.env.MINDOS_CLI_PATH) return process.env.MINDOS_CLI_PATH;
  if (services.runtimeRoot) {
    for (const candidate of [`${services.runtimeRoot}/packages/mindos/bin/cli.js`, `${services.runtimeRoot}/bin/cli.js`]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return packageCliPath();
}
