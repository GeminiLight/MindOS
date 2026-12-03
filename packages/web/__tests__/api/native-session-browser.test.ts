import { describe, expect, it } from 'vitest';
import { GET } from '@/app/api/agent-runtimes/external-sessions/route';

// The route delegates to the shared core table; error mapping and transcript
// parsing are covered in packages/mindos/src/server/routes/run-settings-im-routes.test.ts.
// Tests run with a temporary HOME, so no native transcript store exists here.
describe('native session browser API (Web delegation)', () => {
  it('returns a metadata page without caching', async () => {
    const result = await GET(new Request('http://test/api/agent-runtimes/external-sessions?runtimeId=claude&page=1&cursor=0&query=design'));
    expect(result.status).toBe(200);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(await result.json()).toEqual({ sessions: [], nextCursor: null });
  });

  it.each([
    ['a missing runtimeId', '', 400],
    ['an invalid cursor', 'runtimeId=claude&page=1&cursor=nope', 400],
    ['a session that no longer exists', 'runtimeId=claude&page=1&sessionId=gone', 404],
    ['a runtime without a native browser', 'runtimeId=not-a-runtime&page=1', 501],
  ] as const)('preserves an actionable error for %s', async (_label, query, status) => {
    const result = await GET(new Request(`http://test/api/agent-runtimes/external-sessions?${query}`));
    expect(result.status).toBe(status);
    expect((await result.json()).error).toEqual(expect.any(String));
  });
});
