import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleAgentSessionsPost } from '@geminilight/mindos/server';

/**
 * Echo reads MindOS chat sessions from the host's session store, now inside
 * the shared route table, so suites seed the store (under the per-worker
 * temporary HOME) instead of mocking the package export.
 */
export function seedAgentSessions(sessions: unknown[]): void {
  const storePath = path.join(os.homedir(), '.mindos', 'sessions.json');
  fs.rmSync(path.join(os.homedir(), '.mindos', 'sessions'), { recursive: true, force: true });
  fs.rmSync(storePath, { force: true });
  for (const session of sessions) {
    const result = handleAgentSessionsPost({ session }, { storePath });
    if (result.status !== 200) throw new Error(`could not seed session: ${JSON.stringify(result.body)}`);
  }
}

/** Drop-in for the old `handleAgentSessionsGet` mock: `mockReturnValue({ body })` seeds the store. */
export const agentSessionsStore = {
  mockReturnValue({ body }: { status?: number; body: unknown[] }) {
    seedAgentSessions(body);
  },
};
