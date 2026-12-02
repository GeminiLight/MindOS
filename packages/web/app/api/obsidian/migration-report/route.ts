export const dynamic = 'force-dynamic';
import { getContentVersion } from '@/lib/fs';
import { delegateToMindos } from '../../_mindos-adapter';
export type { ObsidianMigrationReportResponse } from '@geminilight/mindos/server';

// Read-only vault check-up. Content-aware version so the cached report rebuilds
// when notes change, not only when the tree shape does.
export const GET = delegateToMindos('GET', '/api/obsidian/migration-report', { services: { getTreeVersion: getContentVersion } });
