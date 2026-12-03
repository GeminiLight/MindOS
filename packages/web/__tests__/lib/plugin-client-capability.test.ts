import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import {
  clearPluginSurfacesCacheForTests,
  fetchPluginMarkdownPostProcessorSnapshots,
  fetchPluginSurfaces,
} from '@/lib/plugins/client';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: mocks.apiFetch,
}));

const unavailable = () => new ApiError('Obsidian plugins are not available on this MindOS server.', 501, 'capability_unavailable');

/**
 * On the Product Server every Obsidian plugin endpoint answers 501
 * `capability_unavailable`. Editor, search and hotkey hosts call these
 * helpers on every render; they must settle to "no plugin surfaces" once and
 * stop asking, instead of throwing (and retrying) on every call.
 */
describe('plugin client on a server without the Obsidian plugin runtime', () => {
  beforeEach(() => {
    mocks.apiFetch.mockReset();
    clearPluginSurfacesCacheForTests();
  });

  it('resolves surfaces to an empty list and stops requesting after a 501', async () => {
    mocks.apiFetch.mockRejectedValue(unavailable());
    await expect(fetchPluginSurfaces('kind=command')).resolves.toEqual([]);
    await expect(fetchPluginSurfaces('kind=view', { bypassCache: true })).resolves.toEqual([]);
    await expect(fetchPluginMarkdownPostProcessorSnapshots('# Title', 'a.md')).resolves.toEqual([]);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('resolves markdown post-processors to an empty list on a 501', async () => {
    mocks.apiFetch.mockRejectedValue(unavailable());
    await expect(fetchPluginMarkdownPostProcessorSnapshots('# Title', 'a.md')).resolves.toEqual([]);
    await expect(fetchPluginSurfaces()).resolves.toEqual([]);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('still throws ordinary failures so callers keep their error handling', async () => {
    mocks.apiFetch.mockRejectedValueOnce(new ApiError('boom', 500));
    await expect(fetchPluginSurfaces()).rejects.toThrow('boom');
    mocks.apiFetch.mockRejectedValueOnce(new ApiError('not implemented', 501));
    await expect(fetchPluginSurfaces(undefined, { bypassCache: true })).rejects.toThrow('not implemented');
    mocks.apiFetch.mockResolvedValueOnce({ surfaces: [{ id: 's' }] });
    await expect(fetchPluginSurfaces(undefined, { bypassCache: true })).resolves.toEqual([{ id: 's' }]);
  });
});
