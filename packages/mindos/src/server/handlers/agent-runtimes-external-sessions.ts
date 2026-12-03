import {
  browseNativeSessions,
  NativeSessionBrowserError,
} from '../../agent/runtime/adapters/session-transcripts/native-browser.js';
import { listRuntimeSessionTranscripts } from '../../agent/runtime/adapters/session-transcripts/registry.js';
import { json, type MindosServerResponse } from '../response.js';

export type AgentRuntimeExternalSessionsServices = {
  /** Home whose native CLI transcript stores are read (`~/.claude`, `~/.codex`, ...). */
  homeDir?: string;
};

const NO_STORE = { 'Cache-Control': 'no-store' };

function readPositiveInteger(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * `GET /api/agent-runtimes/external-sessions`: lists a native runtime's own
 * session transcripts so a chat can resume or import one. `page=1` is the
 * paged metadata browser; otherwise the legacy full listing.
 */
export async function handleAgentRuntimeExternalSessionsGet(
  query: URLSearchParams,
  services: AgentRuntimeExternalSessionsServices = {},
): Promise<MindosServerResponse<unknown>> {
  try {
    const runtimeId = query.get('runtimeId')?.trim();
    if (!runtimeId) return json({ error: 'runtimeId is required' }, { status: 400 });
    const home = services.homeDir ? { homeDir: services.homeDir } : {};

    if (query.get('page') === '1') {
      const body = await browseNativeSessions({
        runtimeId,
        cwd: query.get('cwd')?.trim() || undefined,
        query: query.get('query') || undefined,
        cursor: query.get('cursor') || undefined,
        limit: query.has('limit') ? Number(query.get('limit')) : undefined,
        sessionId: query.get('sessionId')?.trim() || undefined,
        ...home,
      });
      return json(body, { headers: NO_STORE });
    }

    const sessions = await listRuntimeSessionTranscripts({
      runtimeId,
      cwd: query.get('cwd')?.trim() || undefined,
      sessionId: query.get('sessionId')?.trim() || undefined,
      limit: readPositiveInteger(query.get('limit')),
      ...home,
    });
    return json({ sessions }, { headers: NO_STORE });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'Unknown error');
    return json({ error: message }, { status: error instanceof NativeSessionBrowserError ? error.status : 500 });
  }
}
