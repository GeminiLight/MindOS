import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  MINDOS_WEB_API_ROUTE_OWNERSHIP,
  getMindosWebApiRouteOwnership,
} from '../packages/mindos/src/server/route-ownership';
import { MINDOS_SERVER_ROUTES } from '../packages/mindos/src/server/contract';

const root = resolve(__dirname, '..');
const apiRoot = resolve(root, 'packages/web/app/api');

/**
 * Web-only HTTP methods a delegated route file may export next to its
 * delegations. They are not part of the Product Server contract and are the
 * only non-delegation exports a `mindos-app` file is allowed to carry.
 */
const WEB_ONLY_EXTRA_METHODS: Record<string, string[]> = {};

/**
 * Product Server parity (spec-product-server-route-parity): a Web route is
 * either delegated to the core route table, a declared stream adapter, or an
 * optional capability the core table answers with 501. `host(...)` entries are
 * Web-only routes the Product Server would 404 on; only these, each still
 * being moved, may remain.
 */
// Empty on purpose: every Web API route is served by the core route table
// (delegated or a stream adapter) or answers 501 there as an optional capability.
const HOST_OWNED_ALLOWLIST: Record<string, string> = {};

function listRouteFiles(dir: string): string[] {
  const entries = readdirSync(dir).sort();
  const files: string[] = [];

  for (const entry of entries) {
    const absolute = join(dir, entry);
    const stats = statSync(absolute);
    if (stats.isDirectory()) {
      files.push(...listRouteFiles(absolute));
    } else if (entry === 'route.ts') {
      files.push(absolute);
    }
  }

  return files;
}

function routePathFromFile(file: string): string {
  const relativeRoute = relative(apiRoot, file).split(sep).join('/');
  return `/api/${relativeRoute.replace(/\/route\.ts$/, '')}`;
}

function read(relativePath: string): string {
  return readFileSync(resolve(root, relativePath), 'utf-8');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `export const GET = delegateToMindos('GET', '/api/x')` pairs, keyed by exported method. */
function delegatedMethods(source: string, path: string): Map<string, string> {
  const pattern = new RegExp(`export const (GET|POST|PUT|PATCH|DELETE|OPTIONS) = delegateToMindos\\('(GET|POST|PUT|PATCH|DELETE|OPTIONS)', '${escapeRegExp(path)}'`, 'g');
  const methods = new Map<string, string>();
  for (const match of source.matchAll(pattern)) methods.set(match[1]!, match[2]!);
  return methods;
}

/** Every HTTP method the file exports, delegated or hand-written. */
function exportedMethods(source: string): string[] {
  return [...source.matchAll(/export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE|OPTIONS)\b/g)].map((match) => match[1]!);
}

describe('Web API route ownership contract', () => {
  it('classifies every Next API route exactly once', () => {
    const routePaths = listRouteFiles(apiRoot).map(routePathFromFile);
    const registryPaths = MINDOS_WEB_API_ROUTE_OWNERSHIP.map((route) => route.path);

    expect(new Set(registryPaths).size).toBe(registryPaths.length);
    expect(registryPaths.sort()).toEqual(routePaths.sort());

    for (const path of routePaths) {
      expect(getMindosWebApiRouteOwnership(path), path).toBeDefined();
    }
  });

  it('does not keep stale registry entries for deleted route files', () => {
    for (const route of MINDOS_WEB_API_ROUTE_OWNERSHIP) {
      const file = resolve(root, route.webRouteFile);
      expect(existsSync(file), route.path).toBe(true);
    }
  });

  it('keeps product server routes aligned with product-owned Web routes', () => {
    const productServerPaths = new Set(MINDOS_SERVER_ROUTES.map((route) => route.path));
    const productOwned = MINDOS_WEB_API_ROUTE_OWNERSHIP.filter((route) => route.owner === 'product-owned');

    for (const route of productOwned) {
      expect(productServerPaths.has(route.path), route.path).toBe(true);
    }
  });

  it('serves every product-owned non-stream route through the shared Hono route table', () => {
    const registrySource = read('packages/mindos/src/server/route-ownership.ts');
    // The Next-side glue adapter is gone for good; a new route is either delegated, a stream, host-owned or optional.
    expect(registrySource).not.toContain("'next-response'");
    expect(registrySource).not.toContain('const migrated =');

    const productOwned = MINDOS_WEB_API_ROUTE_OWNERSHIP.filter((route) => route.owner === 'product-owned');
    for (const route of productOwned) {
      expect(['mindos-app', 'stream'], route.path).toContain(route.adapter);
    }
    // Pinned on purpose: adding a delegated route must be a visible decision.
    // 111 = 110 + /api/obsidian/migration-report (read-only vault check-up).
    // 107 = 111 - the adapter / permission / automation / mcp projection
    // routes, which had no client; readiness aggregates them.
    // Product Server parity (spec-product-server-route-parity):
    // +1 /api/auth (group E), +5 content routes (group B),
    // +6 agent-runs/cancel, external-sessions, model-thinking, skill-market/search, two Feishu inbound routes (groups A, D),
    // +25 Echo / research / study routes (group C), +1 agent-runs/reattach (group F).
    // POST /api/space-overview and POST /api/tree-version joined their already
    // delegated GET files (no new route file, count unchanged); /api/assistant-runs
    // moved from host-owned to product-owned with the `stream` adapter, so it is
    // not counted here either.
    expect(MINDOS_WEB_API_ROUTE_OWNERSHIP.filter((route) => route.adapter === 'mindos-app')).toHaveLength(145);
    expect(MINDOS_WEB_API_ROUTE_OWNERSHIP.filter((route) => route.adapter === 'stream').map((route) => route.path).sort())
      .toEqual(['/api/agent/sessions/[sessionId]/turns', '/api/assistant-runs', '/api/events']);
  });

  it('keeps delegated Web routes as one-line hand-offs with no Next-side glue', () => {
    const delegated = MINDOS_WEB_API_ROUTE_OWNERSHIP.filter((route) => route.adapter === 'mindos-app');

    for (const route of delegated) {
      const source = read(route.webRouteFile);
      expect(source, route.path).toContain('_mindos-adapter');
      expect(source, route.path).not.toContain('toNextResponse(');
      // Handlers are reached only through the route table; a direct (non-type) product import means glue crept back.
      expect(source, route.path).not.toMatch(/^import\s+(?!type\b)[^;]*from ['"]@geminilight\/mindos\/server['"]/m);
      expect(source, route.path).not.toMatch(/\bfrom ['"]node:(fs|child_process|os|net)['"]/);
      expect(source, route.path).not.toMatch(/\bfrom ['"](fs|child_process|os|net)['"]/);

      const extras = WEB_ONLY_EXTRA_METHODS[route.path] ?? [];
      const delegations = delegatedMethods(source, route.path);
      for (const [exported, delegatedAs] of delegations) {
        expect(delegatedAs, `${route.path} exports ${exported} but delegates ${delegatedAs}`).toBe(exported);
      }
      const nonDelegated = exportedMethods(source).filter((method) => !delegations.has(method));
      expect(nonDelegated.sort(), `${route.path} hand-written methods`).toEqual([...extras].sort());
      if (extras.length === 0) {
        expect(source.split('\n').length, route.path).toBeLessThanOrEqual(20);
      }
    }
  });

  it('delegates exactly the method set the route table declares for each mindos-app route', () => {
    const tableMethods = new Map<string, Set<string>>();
    for (const route of MINDOS_SERVER_ROUTES) {
      if (!tableMethods.has(route.path)) tableMethods.set(route.path, new Set());
      tableMethods.get(route.path)!.add(route.method);
    }

    const delegated = MINDOS_WEB_API_ROUTE_OWNERSHIP.filter((route) => route.adapter === 'mindos-app');
    for (const route of delegated) {
      const expected = tableMethods.get(route.path);
      expect(expected, `${route.path} is not in MINDOS_SERVER_ROUTES`).toBeDefined();
      const actual = new Set(delegatedMethods(read(route.webRouteFile), route.path).keys());
      for (const method of expected!) {
        expect(actual.has(method), `${route.path} does not delegate ${method}`).toBe(true);
      }
      // OPTIONS is answered app-wide before routing, so a file may delegate it without a table row.
      const unexpected = [...actual].filter((method) => !expected!.has(method) && method !== 'OPTIONS');
      expect(unexpected, `${route.path} delegates methods the table does not declare`).toEqual([]);
    }
  });

  describe('Product Server route parity', () => {
    const tableMethods = (path: string) => new Set(MINDOS_SERVER_ROUTES.filter((route) => route.path === path).map((route) => route.method));

    it('gives every Web API route file an ownership entry', () => {
      const missing = listRouteFiles(apiRoot)
        .map(routePathFromFile)
        .filter((path) => !getMindosWebApiRouteOwnership(path))
        .map((path) => `${path} (packages/web/app${path}/route.ts) has no entry in MINDOS_WEB_API_ROUTE_OWNERSHIP`);
      expect(missing).toEqual([]);
    });

    it('keeps host-owned (Web-only) routes to the explicit allowlist', () => {
      const hostOwned = MINDOS_WEB_API_ROUTE_OWNERSHIP.filter((route) => route.owner === 'host-owned' || route.adapter === 'host');
      const unexpected = hostOwned
        .filter((route) => !HOST_OWNED_ALLOWLIST[route.path])
        .map((route) => `${route.path} is host-owned: the Product Server would 404. Delegate it to the core route table or register a 501 optional capability`);
      expect(unexpected).toEqual([]);

      const hostPaths = new Set(hostOwned.map((route) => route.path));
      const stale = Object.keys(HOST_OWNED_ALLOWLIST)
        .filter((path) => !hostPaths.has(path))
        .map((path) => `${path} is no longer host-owned; remove it from HOST_OWNED_ALLOWLIST`);
      expect(stale).toEqual([]);
      for (const [path, reason] of Object.entries(HOST_OWNED_ALLOWLIST)) {
        expect(reason.trim().length, `${path} allowlist reason`).toBeGreaterThan(20);
      }
    });

    it('registers every optional-capability route method in the core table, so the Product Server answers 501 not 404', () => {
      const missing: string[] = [];
      for (const route of MINDOS_WEB_API_ROUTE_OWNERSHIP.filter((entry) => entry.owner === 'optional-capability')) {
        const declared = tableMethods(route.path);
        const exported = exportedMethods(read(route.webRouteFile));
        expect(exported.length, `${route.path} exports no HTTP method`).toBeGreaterThan(0);
        for (const method of exported) {
          if (!declared.has(method as never)) missing.push(`${method} ${route.path} is optional-capability but not in the core route table (Product Server 404)`);
        }
      }
      expect(missing).toEqual([]);
    });

    it('serves every method a delegated Web route exports from the core route table', () => {
      const missing: string[] = [];
      for (const route of MINDOS_WEB_API_ROUTE_OWNERSHIP.filter((entry) => entry.adapter === 'mindos-app')) {
        const declared = tableMethods(route.path);
        const extras = new Set(WEB_ONLY_EXTRA_METHODS[route.path] ?? []);
        for (const method of exportedMethods(read(route.webRouteFile))) {
          // OPTIONS is answered app-wide before routing.
          if (method === 'OPTIONS' || extras.has(method)) continue;
          if (!declared.has(method as never)) missing.push(`${method} ${route.path} is exported by the Web route but missing from the core route table`);
        }
      }
      expect(missing).toEqual([]);
    });
  });

  it('makes every route carry a phase and residual-risk note', () => {
    for (const route of MINDOS_WEB_API_ROUTE_OWNERSHIP) {
      expect(route.phase, route.path).toMatch(/^Phase [1-8]|Host-owned$/);
      expect(route.residualRisk.trim().length, route.path).toBeGreaterThan(20);
    }
  });

  it('does not keep deferred or planned route states in the OpenCode-quality target', () => {
    const registrySource = read('packages/mindos/src/server/route-ownership.ts');

    expect(registrySource).not.toContain("| 'deferred'");
    expect(registrySource).not.toContain("| 'planned'");
    expect(registrySource).not.toContain('const planned =');

    for (const route of MINDOS_WEB_API_ROUTE_OWNERSHIP) {
      expect(route.owner, route.path).not.toBe('deferred');
      expect(route.adapter, route.path).not.toBe('planned');
    }
  });
});
