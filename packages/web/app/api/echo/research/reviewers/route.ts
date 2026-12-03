export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
import { delegateToMindos } from '../../../_mindos-adapter';

export const GET = delegateToMindos('GET', '/api/echo/research/reviewers');
export const POST = delegateToMindos('POST', '/api/echo/research/reviewers');
export const PATCH = delegateToMindos('PATCH', '/api/echo/research/reviewers');
