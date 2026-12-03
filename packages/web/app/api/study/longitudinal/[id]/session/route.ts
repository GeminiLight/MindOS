export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
import { delegateToMindos } from '../../../../_mindos-adapter';

export const POST = delegateToMindos('POST', '/api/study/longitudinal/[id]/session');
