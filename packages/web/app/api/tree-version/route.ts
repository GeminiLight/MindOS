export const dynamic = 'force-dynamic';
import { delegateToMindos } from '../_mindos-adapter';

export const GET = delegateToMindos('GET', '/api/tree-version');
/** Force refresh (sidebar refresh button): drops the Web lib/fs caches through the knowledge-write hook, then answers like GET. */
export const POST = delegateToMindos('POST', '/api/tree-version');
