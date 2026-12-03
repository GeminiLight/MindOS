import { z } from 'zod';
import {
  SESSION_CONTEXT_AGENTS,
  buildSessionContextCommand,
  getSessionContextHookStatus,
  installSessionContextHook,
  resolveSessionContextInvocation,
  uninstallSessionContextHook,
  type SessionContextAgent,
  type SessionContextHookOptions,
} from '../../agent/config/session-context-hooks.js';
import { listReplaySourcePage, listReplaySources, readReplaySource } from '../../agent/runtime/adapters/replay-sources.js';
import { episodeFromStory, extractBranchStory, validateBranchStory, type ExperienceEpisode } from '../../knowledge/branch-replay/index.js';
import { listBranchStories, readBranchStory, saveBranchStory } from '../../knowledge/branch-replay/store.js';
import { json, type MindosServerResponse } from '../response.js';
import type { MindosRouteContext } from '../route-table.js';
import type { MindosHttpServices } from '../services.js';
import { noStore, ownerBoundary, readStudyBody } from './echo-http.js';
import { echoMindosCliPath } from './echo-host.js';

/**
 * `/api/echo/replays` (branch-story reconstruction from native CLI sessions),
 * `/api/echo/experiences` (owner-only project discovery over those sessions)
 * and `/api/echo/agent-hooks` (the session-context hook switch). Saved stories
 * live under `services.homeDir/.mindos`; native transcripts are read where the
 * agents keep them.
 */

type Ctx = Pick<MindosRouteContext, 'request' | 'url' | 'query' | 'headers' | 'services' | 'signal'>;

const REPLAY_HEADERS = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const replayJson = (body: unknown, status = 200) => json(body, { status, headers: REPLAY_HEADERS });
const storeHome = (services: MindosHttpServices) => services.homeDir;

export async function handleEchoReplaysGet({ query, services }: Ctx): Promise<MindosServerResponse> {
  try {
    const search = query.get('query')?.trim().slice(0, 160);
    const selectedRuntime = query.get('runtime') || 'codex';
    if (!['codex', 'claude'].includes(selectedRuntime)) return replayJson({ error: 'Unsupported source runtime' }, 400);
    const pages = await Promise.allSettled([listReplaySources({ runtime: selectedRuntime, query: search, limit: 16 })]);
    const sources = pages.flatMap((page) => (page.status === 'fulfilled' ? page.value : []));
    const sourceErrors = pages.flatMap((page) => (page.status === 'rejected'
      ? [{ runtime: selectedRuntime, error: page.reason instanceof Error ? page.reason.message : 'Source unavailable' }]
      : []));
    return replayJson({ stories: listBranchStories(storeHome(services)), sources, sourceErrors });
  } catch (error) {
    return replayJson({ error: error instanceof Error ? error.message : 'Could not read replays' }, 500);
  }
}

export async function handleEchoReplaysPost({ request, services, signal }: Ctx): Promise<MindosServerResponse> {
  if (signal.aborted) return replayJson({ error: 'Request cancelled' }, 499);
  let body: Record<string, unknown>;
  try {
    const text = await request.text();
    if (text.length > 150_000) return replayJson({ error: 'Replay request is too large' }, 413);
    body = JSON.parse(text);
    if (!body || typeof body !== 'object' || !['codex', 'claude'].includes(String(body.runtime))
      || typeof body.sessionId !== 'string' || !/^[\w-]{1,100}$/.test(body.sessionId)) {
      return replayJson({ error: 'A valid runtime and sessionId are required' }, 400);
    }
  } catch {
    return replayJson({ error: 'Invalid JSON request' }, 400);
  }
  try {
    const home = storeHome(services);
    const saved = !body.draft && body.op !== 'read' && !body.regenerate ? readBranchStory(`replay-${body.runtime}-${body.sessionId}`, home) : undefined;
    if (saved) return replayJson({ story: saved, generation: 'saved' });
    const source = await readReplaySource(String(body.runtime), String(body.sessionId));
    if (signal.aborted) return replayJson({ error: 'Request cancelled' }, 499);
    if (body.op === 'read') return replayJson({ source });
    let story;
    try { story = body.draft ? validateBranchStory(source, body.draft) : extractBranchStory(source); } catch (error) {
      return replayJson({ error: error instanceof Error ? error.message : 'Source validation failed' }, 422);
    }
    if (!story) return replayJson({ error: '这段会话里暂时没有足够明确的取舍与后续记录。你仍然可以查看原文。', source }, 422);
    if (signal.aborted) return replayJson({ error: 'Request cancelled' }, 499);
    saveBranchStory(story, home);
    return replayJson({ story, generation: 'source-reconstruction' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not prepare this replay';
    return replayJson({ error: message }, /missing|unreadable/i.test(message) ? 404 : 500);
  }
}

const selection = z.object({ runtime: z.enum(['claude', 'codex']), id: z.string().regex(/^[\w-]{1,100}$/) }).strict();
const experiencesInput = z.object({ sources: z.array(selection).min(1).max(8) }).strict();

export async function handleEchoExperiencesGet(ctx: Ctx): Promise<MindosServerResponse> {
  const denied = ownerBoundary(ctx);
  if (denied) return denied;
  const { query, services } = ctx;
  const search = query.get('query')?.trim().slice(0, 160);
  const includeArchived = query.get('archived') === '1';
  const results = await Promise.allSettled((['codex', 'claude'] as const).map(async (runtime) => {
    const cursor = query.get(runtime) || undefined;
    if (cursor === 'done') return { runtime, sources: [], nextCursor: null };
    return { runtime, ...await listReplaySourcePage({ runtime, query: search, limit: 50, cursor, includeArchived }) };
  }));
  const sources = results.flatMap((result) => (result.status === 'fulfilled' ? result.value.sources : []));
  const cursors = { codex: null as string | null, claude: null as string | null };
  const sourceErrors = results.flatMap((result, i) => (result.status === 'rejected'
    ? [{ runtime: ['codex', 'claude'][i], error: '本地会话索引暂时无法读取，可刷新重试。' }]
    : []));
  for (const result of results) if (result.status === 'fulfilled') cursors[result.value.runtime] = result.value.nextCursor;
  const episodes: ExperienceEpisode[] = [];
  for (const source of sources) {
    try {
      const story = readBranchStory(`replay-${source.runtime}-${source.id}`, storeHome(services));
      if (story) episodes.push(episodeFromStory(story, source));
    } catch {
      episodes.push({ source, status: 'unavailable', error: '已保存的剧情暂时无法读取，可查看原文后重试。' });
    }
  }
  return noStore({ sources, episodes, cursors, sourceErrors });
}

export async function handleEchoExperiencesPost(ctx: Ctx): Promise<MindosServerResponse> {
  const denied = ownerBoundary(ctx);
  if (denied) return denied;
  const { request, services, signal } = ctx;
  let input: z.infer<typeof experiencesInput>;
  try { input = experiencesInput.parse(await readStudyBody(request)); } catch { return noStore({ error: '一次选择 1–8 段有效的本地会话。' }, 400); }
  if (signal.aborted) return noStore({ error: '已取消整理。' }, 499);
  const unique = [...new Map(input.sources.map((source) => [`${source.runtime}:${source.id}`, source])).values()];
  const home = storeHome(services);
  // Two readers at once bound file/SDK work; each result remains independently recoverable.
  const episodes: ExperienceEpisode[] = [];
  for (let i = 0; i < unique.length; i += 2) {
    if (signal.aborted) return noStore({ error: '已取消整理。' }, 499);
    const batch = await Promise.all(unique.slice(i, i + 2).map(async (selected): Promise<ExperienceEpisode> => {
      const source = { ...selected, title: selected.id };
      try {
        const existing = readBranchStory(`replay-${selected.runtime}-${selected.id}`, home);
        const raw = existing?.source || await readReplaySource(selected.runtime, selected.id);
        const story = existing || extractBranchStory(raw);
        if (!story) return { source: { ...source, title: raw.title, cwd: raw.cwd, updatedAt: raw.updatedAt, project: raw.project }, status: 'no-decisions' };
        if (!existing && !signal.aborted) saveBranchStory(story, home);
        return episodeFromStory(story, { ...source, cwd: raw.cwd, project: raw.project, updatedAt: raw.updatedAt, title: raw.title });
      } catch {
        return { source, status: 'unavailable', error: '这段会话暂时无法读取。原记录没有被改动，可单独重试。' };
      }
    }));
    episodes.push(...batch);
  }
  return noStore({ episodes });
}

/**
 * Whether Claude Code and Codex load the user's approved rules at session
 * start, and the switch that turns that on or off. Turning it on edits a file
 * in the user's home that MindOS does not own, so the request must say
 * `confirmed: true` (the UI sends it only after showing which file changes).
 * Turning it off removes only MindOS's own entry and needs no confirmation.
 */
function hookOptions(services: MindosHttpServices): SessionContextHookOptions {
  const invocation = resolveSessionContextInvocation({ env: process.env, execPath: process.execPath, cliPath: echoMindosCliPath(services) });
  return { env: process.env, invocation, ...(services.homeDir ? { homeDir: services.homeDir } : {}) };
}

function hookSnapshot(options: SessionContextHookOptions) {
  return {
    command: buildSessionContextCommand(options.invocation),
    agents: SESSION_CONTEXT_AGENTS.map((agent) => {
      const status = getSessionContextHookStatus(agent, options);
      return { agent, state: status.state, path: status.path, ...(status.error ? { error: status.error } : {}) };
    }),
  };
}

export function handleEchoAgentHooksGet({ services }: Ctx): MindosServerResponse {
  return json(hookSnapshot(hookOptions(services)));
}

export async function handleEchoAgentHooksPost({ request, services }: Ctx): Promise<MindosServerResponse> {
  let body: { agent?: unknown; action?: unknown; confirmed?: unknown };
  try { body = (await request.json()) as typeof body; } catch { return json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const agent = typeof body?.agent === 'string' ? body.agent : '';
  if (!(SESSION_CONTEXT_AGENTS as readonly string[]).includes(agent)) {
    return json({ error: `agent must be one of: ${SESSION_CONTEXT_AGENTS.join(', ')}` }, { status: 400 });
  }
  if (body.action !== 'install' && body.action !== 'uninstall') return json({ error: 'action must be install or uninstall' }, { status: 400 });
  if (body.action === 'install' && body.confirmed !== true) {
    return json({ error: 'Installing edits your agent settings; confirm first.' }, { status: 409 });
  }
  const options = hookOptions(services);
  try {
    if (body.action === 'install') installSessionContextHook(agent as SessionContextAgent, options);
    else uninstallSessionContextHook(agent as SessionContextAgent, options);
  } catch (error) {
    // An unparseable settings file or a missing agent is the user's to fix;
    // report it with the current state instead of a bare 500.
    return json({ error: error instanceof Error ? error.message : String(error), ...hookSnapshot(options) }, { status: 422 });
  }
  return json(hookSnapshot(options));
}
