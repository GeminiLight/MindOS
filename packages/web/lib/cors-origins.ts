/**
 * Browser origins allowed to call the MindOS API cross-origin with CORS. The
 * list is the shared core one, used by the Product Server's login route too,
 * so the hosts cannot drift.
 */
export { ALLOWED_ORIGIN_PATTERNS, isAllowedCorsOrigin } from '@geminilight/mindos/foundation';
