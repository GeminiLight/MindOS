export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
import { delegateToMindos } from '../../_mindos-adapter';

// Replay + live stream of a running turn, shared with the Product Server
// (core handlers/agent-runs-reattach.ts); counts as client presence for the
// run's disconnect grace.
export const GET = delegateToMindos('GET', '/api/agent-runs/reattach');
