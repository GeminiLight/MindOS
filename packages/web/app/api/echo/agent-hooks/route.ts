export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
import { delegateToMindos } from '../../_mindos-adapter';

export const GET = delegateToMindos('GET', '/api/echo/agent-hooks');
export const POST = delegateToMindos('POST', '/api/echo/agent-hooks');
