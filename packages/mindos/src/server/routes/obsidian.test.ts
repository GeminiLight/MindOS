import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMindosApp } from '../app.js';
import { MINDOS_SERVER_ROUTES } from '../contract.js';
import { handleSettingsGet, type MindosSettingsServices } from '../handlers/settings.js';
import { createDefaultMindosHttpServices } from '../services.js';
import { OBSIDIAN_PLUGINS_CAPABILITY } from '../host-capabilities.js';

/**
 * The Obsidian compatibility host runs community plugins inside the Web host's
 * Node process and is not ported to the Product Server (spec group G). The
 * Product Server must still answer these paths honestly: 501
 * `capability_unavailable`, never 404.
 */
export const OBSIDIAN_ROUTE_METHODS: Record<string, string[]> = {
  '/api/obsidian-plugins': ['GET', 'POST'],
  '/api/obsidian-plugins/package': ['GET'],
  '/api/obsidian-plugins/data': ['GET', 'POST'],
  '/api/obsidian-plugins/vault': ['GET'],
  '/api/obsidian-plugins/markdown-code-blocks': ['POST'],
  '/api/obsidian-plugins/markdown-post-processors': ['POST'],
  '/api/obsidian-plugins/native-query': ['GET'],
  '/api/obsidian-plugins/settings': ['GET', 'POST'],
  '/api/obsidian-plugins/styles': ['GET'],
  '/api/obsidian-plugins/views': ['GET'],
  '/api/obsidian/compat-report': ['GET'],
  '/api/obsidian/import': ['POST'],
  '/api/plugins/catalog': ['GET'],
  '/api/plugins/surfaces': ['GET'],
};

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()?.(); });

function productServer(auth: 'host' | 'contract' = 'host') {
  const root = mkdtempSync(join(tmpdir(), 'mindos-obsidian-routes-'));
  const services = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => ({ mindRoot: root }) });
  cleanups.push(() => { services.dispose?.(); rmSync(root, { recursive: true, force: true }); });
  return { root, services, app: createMindosApp({ services, auth, staticFallback: false }) };
}

describe('Obsidian / plugin routes on the Product Server', () => {
  it('declares every Web-exported method in the shared route table, behind auth', () => {
    for (const [path, methods] of Object.entries(OBSIDIAN_ROUTE_METHODS)) {
      const declared = MINDOS_SERVER_ROUTES.filter((route) => route.path === path);
      expect(declared.map((route) => route.method).sort(), path).toEqual([...methods].sort());
      for (const route of declared) expect(route.auth, `${route.method} ${path}`).toBe('required');
    }
  });

  it('answers 501 capability_unavailable (not 404) for every method', async () => {
    const { app } = productServer();
    for (const [path, methods] of Object.entries(OBSIDIAN_ROUTE_METHODS)) {
      for (const method of methods) {
        const res = await app.fetch(new Request(`http://localhost${path}?vaultRoot=/tmp/x&pluginId=p`, {
          method,
          ...(method === 'POST' ? { body: '{"pluginId":"p"}', headers: { 'content-type': 'application/json' } } : {}),
        }));
        expect(res.status, `${method} ${path}`).toBe(501);
        const body = await res.json() as Record<string, unknown>;
        expect(body, `${method} ${path}`).toMatchObject({
          ok: false,
          code: 'capability_unavailable',
          capability: OBSIDIAN_PLUGINS_CAPABILITY,
          error: expect.stringMatching(/Obsidian plugins/),
        });
      }
    }
  });

  it('does not read or reject the request body (empty or invalid JSON still answers 501)', async () => {
    const { app } = productServer();
    for (const body of ['', 'not json', '{'.repeat(10)]) {
      const res = await app.fetch(new Request('http://localhost/api/obsidian/import', { method: 'POST', body }));
      expect(res.status).toBe(501);
    }
  });

  it('keeps the routes behind auth on a protected install', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mindos-obsidian-auth-'));
    const services = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => ({ mindRoot: root, authToken: 'secret-token' }) });
    cleanups.push(() => { services.dispose?.(); rmSync(root, { recursive: true, force: true }); });
    const app = createMindosApp({ services, auth: 'contract', staticFallback: false });
    const res = await app.fetch(new Request('http://localhost/api/plugins/catalog'));
    expect(res.status).toBe(401);
  });

  it('still 404s for an unknown sibling path', async () => {
    const { app } = productServer();
    const res = await app.fetch(new Request('http://localhost/api/obsidian-plugins/not-a-route'));
    expect(res.status).toBe(404);
  });
});

describe('settings payload host capabilities', () => {
  it('reports obsidianPlugins=false on Product Server default services', async () => {
    const { app } = productServer();
    const res = await app.fetch(new Request('http://localhost/api/settings'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ capabilities: { obsidianPlugins: false } });
  });

  it('reports obsidianPlugins=true when the host injects the runtime capability', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mindos-obsidian-host-'));
    const base = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => ({ mindRoot: root }) });
    cleanups.push(() => { base.dispose?.(); rmSync(root, { recursive: true, force: true }); });
    const app = createMindosApp({ services: { ...base, hostCapabilities: { obsidianPlugins: true } }, auth: 'host', staticFallback: false });
    const res = await app.fetch(new Request('http://localhost/api/settings'));
    expect(await res.json()).toMatchObject({ capabilities: { obsidianPlugins: true } });
  });

  it('treats a missing or non-boolean capability as unavailable', () => {
    const services = {
      readSettings: () => ({}),
      writeSettings: () => {},
      readWebSearchConfig: () => ({}),
      writeWebSearchConfig: () => {},
      parseProviders: () => [],
      getEmbeddingStatus: () => null,
      invalidateCache: () => {},
      providerEnv: { ids: [], getApiKeyEnvVar: () => undefined, getApiKeyFromEnv: () => undefined },
      hostCapabilities: { obsidianPlugins: 'yes' as unknown as boolean },
    } satisfies MindosSettingsServices;
    const res = handleSettingsGet(services);
    expect((res.body as { capabilities: unknown }).capabilities).toEqual({ obsidianPlugins: false });
  });
});
