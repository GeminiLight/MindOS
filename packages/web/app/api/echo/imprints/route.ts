export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
import { delegateToMindos } from '../../_mindos-adapter';

export const GET = delegateToMindos('GET', '/api/echo/imprints');
export const POST = delegateToMindos('POST', '/api/echo/imprints');
export const PATCH = delegateToMindos('PATCH', '/api/echo/imprints');
export const DELETE = delegateToMindos('DELETE', '/api/echo/imprints');
