import type { MindosEchoHostServices, MindosHttpServices } from '@geminilight/mindos/server';
import type { AiTaskRunnerLike } from '@geminilight/mindos/knowledge/echo';
import { resolveMindosCliPath } from '@/lib/project-root';
import { currentComparisonRuntime } from '@/lib/method-comparison-runtime';
import { studyExecutionReadiness } from '@/lib/study-coaching-config';
import { executeMethodComparison, executeStudyCoaching } from '@/lib/study-coaching-executor';

/**
 * Echo capabilities the Web host keeps: its SDK model client for card and
 * imprint generation, its settings store for the isolated study runtime, and
 * the project-root CLI path for session-context hooks. Each call goes through
 * the `@/lib` export at call time so route tests can mock those modules.
 */
export function createWebEchoServices(): Pick<MindosHttpServices, 'echo'> {
  // The SDK client is loaded on first generation, not by every delegated route.
  const runner: AiTaskRunnerLike = {
    run: async (task, input, options) => {
      const { createDefaultAiTaskRunner } = await import('@/lib/ai/model-client');
      return createDefaultAiTaskRunner().run(task, input, options);
    },
  };
  const echo: MindosEchoHostServices = {
    createAiTaskRunner: () => runner,
    study: {
      currentComparisonRuntime: () => currentComparisonRuntime(),
      studyExecutionReadiness: (protocol) => studyExecutionReadiness(protocol),
      executeStudyCoaching: (input, signal) => executeStudyCoaching(input, signal),
      executeMethodComparison: (input, signal) => executeMethodComparison(input, signal),
    },
    mindosCliPath: () => resolveMindosCliPath(),
  };
  return { echo };
}
