export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextRequest, NextResponse } from 'next/server';
import {
  SESSION_CONTEXT_AGENTS,
  buildSessionContextCommand,
  getSessionContextHookStatus,
  installSessionContextHook,
  resolveSessionContextInvocation,
  uninstallSessionContextHook,
  type SessionContextAgent,
  type SessionContextHookOptions,
} from '@geminilight/mindos/server';
import { handleRouteErrorSimple } from '@/lib/errors';
import { resolveMindosCliPath } from '@/lib/project-root';

/**
 * Whether Claude Code and Codex load the user's approved rules at session
 * start, and the switch that turns that on or off.
 *
 * Turning it on edits a file in the user's home that MindOS does not own, so
 * the request must say `confirmed: true` — the UI sends it only after showing
 * the user which file changes. Turning it off removes only MindOS's own entry
 * and needs no confirmation.
 */

type HooksPostBody = { agent?: unknown; action?: unknown; confirmed?: unknown };

function hookOptions(): SessionContextHookOptions {
  const invocation = resolveSessionContextInvocation({
    env: process.env,
    execPath: process.execPath,
    cliPath: resolveMindosCliPath(),
  });
  return { env: process.env, invocation };
}

function snapshot(options: SessionContextHookOptions) {
  return {
    command: buildSessionContextCommand(options.invocation),
    agents: SESSION_CONTEXT_AGENTS.map((agent) => {
      const status = getSessionContextHookStatus(agent, options);
      return { agent, state: status.state, path: status.path, ...(status.error ? { error: status.error } : {}) };
    }),
  };
}

export function GET() {
  try {
    return NextResponse.json(snapshot(hookOptions()));
  } catch (error) {
    return handleRouteErrorSimple(error);
  }
}

export async function POST(req: NextRequest) {
  let body: HooksPostBody;
  try {
    body = (await req.json()) as HooksPostBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const agent = typeof body.agent === 'string' ? body.agent : '';
  if (!(SESSION_CONTEXT_AGENTS as readonly string[]).includes(agent)) {
    return NextResponse.json({ error: `agent must be one of: ${SESSION_CONTEXT_AGENTS.join(', ')}` }, { status: 400 });
  }
  if (body.action !== 'install' && body.action !== 'uninstall') {
    return NextResponse.json({ error: 'action must be install or uninstall' }, { status: 400 });
  }
  if (body.action === 'install' && body.confirmed !== true) {
    return NextResponse.json({ error: 'Installing edits your agent settings; confirm first.' }, { status: 409 });
  }

  try {
    const options = hookOptions();
    try {
      if (body.action === 'install') installSessionContextHook(agent as SessionContextAgent, options);
      else uninstallSessionContextHook(agent as SessionContextAgent, options);
    } catch (error) {
      // An unparseable settings file or a missing agent is the user's to fix;
      // report it with the current state instead of a bare 500.
      return NextResponse.json(
        { error: error instanceof Error ? error.message : String(error), ...snapshot(options) },
        { status: 422 },
      );
    }
    return NextResponse.json(snapshot(options));
  } catch (error) {
    return handleRouteErrorSimple(error);
  }
}
