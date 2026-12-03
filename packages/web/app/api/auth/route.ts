export const dynamic = 'force-dynamic';
import { delegateToMindos } from '../_mindos-adapter';

// Web password login, shared with the Product Server (core handlers/auth.ts).
// The proxy answers CORS preflights for every /api route before they get here.
export const POST = delegateToMindos('POST', '/api/auth');
export const DELETE = delegateToMindos('DELETE', '/api/auth');
