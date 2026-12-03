export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
import { delegateToMindos } from '../../../_mindos-adapter';

export const GET = delegateToMindos('GET', '/api/study/longitudinal/[id]');
export const PATCH = delegateToMindos('PATCH', '/api/study/longitudinal/[id]');
