import { afterEach, describe, expect, it, vi } from 'vitest';

type WriteQueue = typeof import('./write-queue.js');

async function freshInstance(): Promise<WriteQueue> {
  vi.resetModules();
  return import('./write-queue.js');
}

describe('capsule write queue is one per process', () => {
  afterEach(async () => {
    const queue = await import('./write-queue.js');
    await queue.flushAllCapsuleWrites();
  });

  it('lets a second module instance flush writes queued by the first', async () => {
    const first = await freshInstance();
    const second = await freshInstance();
    expect(second).not.toBe(first); // a real duplicate, as vi.resetModules or a second bundle makes

    let landed = false;
    first.enqueueCapsuleWrite('run-a', async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      landed = true;
    });

    await second.flushAllCapsuleWrites();

    expect(landed).toBe(true);
  });

  it('shares the pending overlay, so reads in either instance see the same state', async () => {
    const first = await freshInstance();
    const second = await freshInstance();
    const entry = { mindRootKey: '/m', file: '/m/a.json', capsule: { id: 'run-b' } as never, landed: false };

    first.setPendingCapsule('run-b', entry);

    expect(second.getPendingCapsule('run-b')).toBe(entry);
    second.clearPendingCapsule('run-b', entry.capsule);
    expect(first.getPendingCapsule('run-b')).toBeUndefined();
  });

  it('reports a failed write to whichever instance flushes that run', async () => {
    const first = await freshInstance();
    const second = await freshInstance();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    first.enqueueCapsuleWrite('run-c', async () => { throw new Error('disk gone'); });

    await expect(second.flushCapsuleWrites('run-c')).rejects.toThrow('disk gone');
    spy.mockRestore();
  });
});
