import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMindosApp } from '../app.js';
import { MINDOS_SERVER_ROUTES } from '../contract.js';
import { createDefaultMindosHttpServices } from '../services.js';

/**
 * Echo and the research / study flows used to exist only in the Next host, so
 * the Product Server (npm installs) answered 404 for the whole feature. Every
 * method the Web route files exported must now be served by the shared table.
 */
export const ECHO_ROUTE_METHODS: Record<string, string[]> = {
  '/api/echo': ['GET', 'POST'],
  '/api/echo/replays': ['GET', 'POST'],
  '/api/echo/experiences': ['GET', 'POST'],
  '/api/echo/agent-hooks': ['GET', 'POST'],
  '/api/echo/cards': ['GET', 'POST', 'PATCH', 'DELETE'],
  '/api/echo/imprints': ['GET', 'POST', 'PATCH', 'DELETE'],
  '/api/echo/corrections': ['POST'],
  '/api/echo/coevolution': ['GET', 'POST', 'PATCH'],
  '/api/echo/inquiries': ['GET', 'POST', 'PATCH'],
  '/api/echo/inquiries/methods': ['GET'],
  '/api/echo/learning': ['GET', 'POST', 'PATCH'],
  '/api/echo/longitudinal': ['GET', 'POST', 'PATCH'],
  '/api/echo/method-checks': ['GET', 'POST', 'PATCH'],
  '/api/echo/method-comparisons': ['GET', 'POST', 'PATCH'],
  '/api/echo/research': ['GET', 'POST', 'PATCH'],
  '/api/echo/research/export': ['GET'],
  '/api/echo/research/invitations': ['GET', 'POST', 'PATCH'],
  '/api/echo/research/reviewers': ['GET', 'POST', 'PATCH'],
  '/api/echo/transfer': ['GET', 'POST', 'PATCH'],
  '/api/study/longitudinal/[id]': ['GET', 'PATCH'],
  '/api/study/longitudinal/[id]/session': ['POST'],
  '/api/study/participate/[id]': ['GET', 'PATCH'],
  '/api/study/participate/[id]/session': ['POST'],
  '/api/study/review/[id]': ['GET', 'PATCH'],
  '/api/study/review/[id]/session': ['POST'],
};

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()?.(); });

function productServer(auth: 'host' | 'contract' = 'host') {
  const root = mkdtempSync(join(tmpdir(), 'mindos-echo-routes-'));
  const services = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => ({ mindRoot: root }) });
  cleanups.push(() => { services.dispose?.(); rmSync(root, { recursive: true, force: true }); });
  return { root, app: createMindosApp({ services, auth, staticFallback: false }) };
}

const concrete = (path: string) => path
  .replace('/api/study/longitudinal/[id]', '/api/study/longitudinal/cohort-0123456789abcdef01234567')
  .replace(/\[id\]/, 'study-0123456789abcdef01234567');

describe('Echo / research / study routes on the Product Server', () => {
  it('declares every Web-exported method in the shared route table', () => {
    for (const [path, methods] of Object.entries(ECHO_ROUTE_METHODS)) {
      const declared = MINDOS_SERVER_ROUTES.filter((route) => route.path === path).map((route) => route.method).sort();
      expect(declared, path).toEqual([...methods].sort());
    }
  });

  it('answers every moved route with something other than 404', async () => {
    const { app } = productServer();
    for (const [path, methods] of Object.entries(ECHO_ROUTE_METHODS)) {
      for (const method of methods) {
        const init: RequestInit = { method, headers: { 'content-type': 'application/json' } };
        if (method !== 'GET') init.body = '{}';
        const res = await app.fetch(new Request(`http://localhost${concrete(path)}`, init));
        expect(res.status, `${method} ${path}`).not.toBe(404);
      }
    }
  });

  it('keeps participant and reviewer routes public (they authenticate invitation cookies themselves)', () => {
    for (const path of Object.keys(ECHO_ROUTE_METHODS)) {
      const expected = path.startsWith('/api/study/') ? 'public' : 'required';
      for (const route of MINDOS_SERVER_ROUTES.filter((item) => item.path === path)) {
        expect(route.auth, `${route.method} ${path}`).toBe(expected);
      }
    }
  });
});
