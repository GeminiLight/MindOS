export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
import { delegateToMindos } from '../../_mindos-adapter';

export const GET = delegateToMindos('GET', '/api/echo/method-checks');
export const POST = delegateToMindos('POST', '/api/echo/method-checks');
export const PATCH = delegateToMindos('PATCH', '/api/echo/method-checks');
