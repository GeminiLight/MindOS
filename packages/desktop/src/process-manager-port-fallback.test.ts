import net from 'net';
import { afterEach, describe, expect, it } from 'vitest';
import { ProcessManager } from './process-manager';

/**
 * On restart the manager waits for its old port, then falls back to the next
 * free one. It used to probe the range, discard the port it found, and hand
 * back the occupied one, so the respawn hit EADDRINUSE.
 */

const servers: net.Server[] = [];

function occupy(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { servers.push(server); resolve(); });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function manager(): { waitForPortOrFallback(port: number): Promise<number> } {
  const pm = new ProcessManager({
    nodePath: '/usr/bin/node',
    npxPath: '/usr/bin/npx',
    projectRoot: '/fake',
    webPort: 1,
    mcpPort: 2,
    mindRoot: '/fake/mind',
  });
  (pm as unknown as { portReleaseWaitMs: number }).portReleaseWaitMs = 300;
  return pm as unknown as { waitForPortOrFallback(port: number): Promise<number> };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((r) => server.close(r))));
});

describe('ProcessManager port fallback', () => {
  it('reuses the old port when it is free', async () => {
    const port = await freePort();
    await expect(manager().waitForPortOrFallback(port)).resolves.toBe(port);
  });

  it('moves to a free port instead of returning the occupied one', async () => {
    const port = await freePort();
    await occupy(port);
    const chosen = await manager().waitForPortOrFallback(port);
    expect(chosen).not.toBe(port);
    expect(chosen).toBeGreaterThan(port);
    expect(chosen).toBeLessThanOrEqual(port + 11);
  });
});
