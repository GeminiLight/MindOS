export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
import { delegateToMindos } from '../../_mindos-adapter';

export const GET = delegateToMindos('GET', '/api/echo/method-comparisons');
export const POST = delegateToMindos('POST', '/api/echo/method-comparisons');
export const PATCH = delegateToMindos('PATCH', '/api/echo/method-comparisons');
