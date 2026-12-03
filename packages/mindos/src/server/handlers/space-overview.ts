import { posix } from 'node:path';
import { resolveExistingSafe } from '../../foundation/security/index.js';
import { queryValue, type MindosRequestQuery } from '../context.js';
import { collectAllFilesFromMindRoot } from '../runtime.js';
import { json, privateCacheHeaders, type MindosServerResponse } from '../response.js';
import type { MindosRuntimeSettings } from '../runtime.js';
import { createRuntimeAiModelClient, isRuntimeAiModelConfigured } from './echo-host.js';
import {
  compileSpaceOverview,
  isCompileError,
  SPACE_OVERVIEW_NO_API_KEY_MESSAGE,
  type CompileError,
  type CompileResult,
} from './space-overview-compile.js';

export type SpaceOverviewHandlerServices = {
  mindRoot: string;
  collectAllFiles?: () => string[];
};

export type SpaceOverviewPayload = {
  fileCount: number;
};

export function handleSpaceOverviewGet(
  query: MindosRequestQuery | undefined,
  services: SpaceOverviewHandlerServices,
): MindosServerResponse<SpaceOverviewPayload | { error: string }> {
  const space = normalizeSpace(queryValue(query, 'space'));
  if (!space) return json({ error: 'space parameter required' }, { status: 400 });

  try {
    resolveExistingSafe(services.mindRoot, space);
  } catch {
    return json({ error: 'Access denied' }, { status: 403 });
  }

  const files = services.collectAllFiles?.() ?? collectAllFilesFromMindRoot(services.mindRoot);
  const prefix = space === '.' ? '' : `${space}/`;
  const fileCount = files.filter((filePath) => {
    const normalized = normalizeSpace(filePath);
    return normalized ? normalized.startsWith(prefix) : false;
  }).length;

  return json({ fileCount }, { headers: privateCacheHeaders(30) });
}

export const SPACE_OVERVIEW_COMPILE_TIMEOUT_MS = 60_000;

export type SpaceOverviewPostServices = SpaceOverviewHandlerServices & {
  readSettings(): MindosRuntimeSettings;
  invalidateTreeCache?(): void;
  knowledgeWrites?: { onChanged?(change: { treeChanged: boolean; paths: string[] }): void };
};

/**
 * Generates `<space>/README.md` with the configured model through the core
 * tool-free model client (the one Echo uses), with a 60 second budget.
 * Shared by `POST /api/space-overview` and the agent's `compile_space_overview`
 * tool. Throws when `space` escapes the mind root.
 */
export async function generateSpaceOverview(
  space: string,
  services: SpaceOverviewPostServices,
  options: { timeoutMs?: number; fetcher?: typeof fetch } = {},
): Promise<CompileResult | CompileError> {
  const settings = services.readSettings();
  if (!isRuntimeAiModelConfigured(settings)) return { code: 'no_api_key', message: SPACE_OVERVIEW_NO_API_KEY_MESSAGE };
  const model = createRuntimeAiModelClient(() => settings, options.fetcher);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? SPACE_OVERVIEW_COMPILE_TIMEOUT_MS);
  try {
    return await compileSpaceOverview(space, {
      mindRoot: services.mindRoot,
      collectAllFiles: () => services.collectAllFiles?.() ?? collectAllFilesFromMindRoot(services.mindRoot),
      complete: async (prompt, signal) => (await model.completeText({
        taskId: 'space-overview',
        promptVersion: '1',
        messages: [{ role: 'user', content: prompt }],
        modelProfile: 'chat',
        signal,
      })).text,
      // The README may be new, so the tree shape can change (Web drops its lib/fs caches).
      onWritten: () => {
        services.invalidateTreeCache?.();
        services.knowledgeWrites?.onChanged?.({ treeChanged: true, paths: [posix.join(space, 'README.md')] });
      },
    }, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `POST /api/space-overview`: 400 without a space, 401 `no_api_key` when no
 * model is configured, 403 outside the mind root, 400 for other compile errors.
 */
export async function handleSpaceOverviewPost(
  body: unknown,
  services: SpaceOverviewPostServices,
  options: { timeoutMs?: number; fetcher?: typeof fetch } = {},
): Promise<MindosServerResponse<CompileResult | { error: string; code?: string }>> {
  const space = body && typeof body === 'object' ? (body as { space?: unknown }).space : undefined;
  if (!space || typeof space !== 'string') return json({ error: 'space field required' }, { status: 400 });
  try {
    resolveExistingSafe(services.mindRoot, space);
  } catch {
    return json({ error: 'Access denied' }, { status: 403 });
  }
  const result = await generateSpaceOverview(space, services, options);
  if (isCompileError(result)) {
    return json({ error: result.message, code: result.code }, { status: result.code === 'no_api_key' ? 401 : 400 });
  }
  return json(result);
}

function normalizeSpace(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const normalized = posix.normalize(value.trim().replace(/\\/g, '/').replace(/^\/+/, ''));
  if (!normalized || normalized === '..' || normalized.startsWith('../')) return normalized;
  return normalized;
}
