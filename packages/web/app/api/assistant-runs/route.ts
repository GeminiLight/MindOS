export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { resolveAssistantRun } from '@geminilight/mindos/server';
import { getMindRoot } from '@/lib/fs';
import { handleRouteErrorSimple } from '@/lib/errors';
import { runAgentTurnRequestBody } from '../agent/_lib/turn-runner';
import type { AgentTurnRequestBody } from '../agent/_lib/turn-request';

/**
 * Stream adapter (like `/api/agent/sessions/[sessionId]/turns`): request
 * parsing and assistant resolution are the core `resolveAssistantRun`, the
 * same code the Product Server route uses; the turn runs through the Next
 * turn runner because it needs the live request (headers, abort signal).
 */
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = undefined;
  }

  try {
    const resolved = resolveAssistantRun(body, { mindRoot: getMindRoot() });
    if (!resolved.ok) return NextResponse.json(resolved.body, { status: resolved.status });
    return runAgentTurnRequestBody(resolved.turnBody as AgentTurnRequestBody, {
      headers: req.headers,
      signal: req.signal,
      request: req,
      activeAssistant: resolved.activeAssistant,
    });
  } catch (error) {
    return handleRouteErrorSimple(error);
  }
}
