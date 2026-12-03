export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
import { delegateToMindos } from '../../_mindos-adapter';

export const GET = delegateToMindos('GET', '/api/echo/cards');
export const POST = delegateToMindos('POST', '/api/echo/cards');
export const PATCH = delegateToMindos('PATCH', '/api/echo/cards');
export const DELETE = delegateToMindos('DELETE', '/api/echo/cards');
