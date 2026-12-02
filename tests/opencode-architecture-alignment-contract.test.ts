import { privateCheckout } from './helpers/private-checkout';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(resolve(root, relativePath), 'utf-8')) as T;
}

function readText(relativePath: string): string {
  return readFileSync(resolve(root, relativePath), 'utf-8');
}

describe('OpenCode architecture alignment', () => {
  it.skipIf(!privateCheckout)('documents the source/runtime/client boundary migration', () => {
    const specPath = 'wiki/specs/spec-opencode-architecture-alignment.md';
    expect(existsSync(resolve(root, specPath))).toBe(true);

    const spec = readText(specPath);
    for (const section of [
      '## 目标',
      '## 现状分析',
      '## 数据流 / 状态流',
      '## 方案',
      '## 影响范围',
      '## 边界 case 与风险',
      '## 验收标准',
    ]) {
      expect(spec).toContain(section);
    }

    expect(spec).toContain('@geminilight/mindos/client');
    expect(spec).toContain('@geminilight/mindos/server');
    expect(spec).toContain('platform runtime');
    expect(spec).toContain('serve');
  });

  it.skipIf(!privateCheckout)('documents the agent architecture cleanup', () => {
    const specPath = 'wiki/specs/spec-agent-architecture-cleanup.md';
    expect(existsSync(resolve(root, specPath))).toBe(true);

    const spec = readText(specPath);
    for (const section of [
      '## 目标',
      '## 现状分析',
      '## 数据流 / 状态流',
      '## 方案',
      '## 影响范围',
      '## 边界 case 与风险',
      '## 验收标准',
    ]) {
      expect(spec).toContain(section);
    }

    expect(spec).toContain('packages/mindos/src/agent/runtime');
    expect(spec).toContain('packages/mindos/src/agent/turn');
    expect(spec).toContain('packages/mindos/src/agent/mindos-pi/runtime.ts');
    expect(spec).toContain('package exports');
  });

  it('keeps Web on package exports', () => {
    const webTsconfig = readJson<{ compilerOptions?: { paths?: Record<string, unknown> } }>('packages/web/tsconfig.json');
    expect(webTsconfig.compilerOptions?.paths?.['@geminilight/mindos/agent']).toBeUndefined();
  });

  it('keeps the product package as the runtime owner but exposes a narrow client SDK boundary', () => {
    const pkg = readJson<{
      exports?: Record<string, { types?: string; import?: string }>;
      files?: string[];
    }>('packages/mindos/package.json');

    expect(pkg.exports?.['./client']).toEqual({
      types: './dist/client.d.ts',
      import: './dist/client.js',
    });
    expect(pkg.exports?.['./server']).toEqual({
      types: './dist/server.d.ts',
      import: './dist/server.js',
    });
    expect(pkg.exports?.['./plugin']).toEqual({
      types: './dist/plugin.d.ts',
      import: './dist/plugin.js',
    });
    expect(pkg.exports?.['./tool']).toEqual({
      types: './dist/tool.d.ts',
      import: './dist/tool.js',
    });
    expect(Object.keys(pkg.exports ?? {}).filter(key => key.startsWith('./agent/') && key.includes('*'))).toEqual([]);
    expect(pkg.exports?.['./session']).toBeUndefined();
    expect(pkg.exports?.['./session/pi-coding-agent']).toBeUndefined();
    expect(pkg.exports?.['./agent']).toEqual({
      types: './dist/agent.d.ts',
      import: './dist/agent.js',
    });
    expect(pkg.exports?.['./agent/turn']).toEqual({
      types: './dist/agent/turn/index.d.ts',
      import: './dist/agent/turn/index.js',
    });
    expect(pkg.exports?.['./agent/runtime']).toEqual({
      types: './dist/agent/runtime/index.d.ts',
      import: './dist/agent/runtime/index.js',
    });
    expect(pkg.exports?.['./agent/runtime/adapters']).toEqual({
      types: './dist/agent/runtime/adapters/index.d.ts',
      import: './dist/agent/runtime/adapters/index.js',
    });
    expect(pkg.exports?.['./agent/ledger']).toEqual({
      types: './dist/agent/ledger/index.d.ts',
      import: './dist/agent/ledger/index.js',
    });
    expect(pkg.exports?.['./agent/bridges']).toEqual({
      types: './dist/agent/bridges/index.d.ts',
      import: './dist/agent/bridges/index.js',
    });
    expect(pkg.exports?.['./agent/stream']).toEqual({
      types: './dist/agent/stream/index.d.ts',
      import: './dist/agent/stream/index.js',
    });
    expect(pkg.exports?.['./agent/subagent']).toEqual({
      types: './dist/agent/subagent/index.d.ts',
      import: './dist/agent/subagent/index.js',
    });
    expect(pkg.exports?.['./agent/mindos-pi']).toEqual({
      types: './dist/agent/mindos-pi/index.d.ts',
      import: './dist/agent/mindos-pi/index.js',
    });
    expect(pkg.exports?.['./agent/mindos-pi/extension']).toEqual({
      types: './dist/agent/mindos-pi/extension/index.d.ts',
      import: './dist/agent/mindos-pi/extension/index.js',
    });
    expect(pkg.exports?.['./agent/pi']).toBeUndefined();
    expect(pkg.exports?.['./agent-runtime']).toBeUndefined();
    expect(pkg.exports?.['./agent-runtime/adapters']).toBeUndefined();
    expect(pkg.exports?.['./agent-runtime/adapters/*']).toBeUndefined();
    expect(pkg.files).toContain('dist/');
  });

  it('provides an OpenCode-style client and server launcher API', () => {
    const source = readText('packages/mindos/src/client.ts');

    expect(source).toContain('createMindosClient');
    expect(source).toContain('createMindosServer');
    expect(source).toContain('agentTurnStream');
    expect(source).toContain('parseMindosSseLine');
    expect(source).toContain('/api/health');
    expect(source).toContain('/api/settings');
    expect(source).toContain('/api/mcp/status');
    expect(source).toContain('MINDOS_AUTH_TOKEN');
    expect(source).toContain('childProcess.spawn');
  });

  it('keeps serve as a CLI alias for server-oriented integrations', () => {
    const cli = readText('packages/mindos/bin/cli.js');
    const start = readText('packages/mindos/bin/commands/start.js');

    expect(start).toContain("aliases: ['serve']");
    expect(readText('packages/mindos/src/cli-runtime.js')).toContain("'serve': startCmd");
    expect(cli).toContain('runMindosCli');
    expect(cli).not.toContain("import * as agentCmd");
  });

  it('keeps CLI runtime in product source and platform runtime artifacts', () => {
    const runtime = readText('packages/mindos/src/cli-runtime.js');
    const builder = readText('scripts/build-platform-packages.mjs');

    expect(runtime).toContain('export async function runMindosCli');
    expect(runtime).toContain('../bin/commands/start.js');
    expect(runtime).toContain('createCommandRegistry');
    expect(builder).toContain('src/cli-runtime.js');
  });

  it('makes low-risk Web routes adapt the product server contract instead of owning it', () => {
    const healthRoute = readText('packages/web/app/api/health/route.ts');
    const filesRoute = readText('packages/web/app/api/files/route.ts');
    const rawRoute = readText('packages/web/app/api/file/raw/route.ts');
    const searchRoute = readText('packages/web/app/api/search/route.ts');
    const settingsRoute = readText('packages/web/app/api/settings/route.ts');
    const mcpStatusRoute = readText('packages/web/app/api/mcp/status/route.ts');
    const server = readText('packages/mindos/src/server/index.ts');

    expect(server).toContain('createMindosHealth');
    expect(server).toContain('getMindosServerContract');
    expect(server).toContain('handleRawFile');
    expect(server).toContain('handleSettingsGet');
    expect(server).toContain('handleMcpStatus');
    // health/files/search hand the request to the shared Hono route table via
    // the Web adapter, which is itself a thin @geminilight/mindos/server client.
    const adapter = readText('packages/web/app/api/_mindos-adapter.ts');
    expect(adapter).toContain("from '@geminilight/mindos/server'");
    expect(healthRoute).toContain("delegateToMindos('GET', '/api/health')");
    expect(filesRoute).toContain("delegateToMindos('GET', '/api/files')");
    expect(searchRoute).toContain("delegateToMindos('GET', '/api/search')");
    expect(rawRoute).toContain("delegateToMindos('GET', '/api/file/raw')");
    expect(settingsRoute).toContain("delegateToMindos('GET', '/api/settings')");
    expect(mcpStatusRoute).toContain("delegateToMindos('GET', '/api/mcp/status')");
    expect(healthRoute).not.toContain('function readVersion');
    expect(healthRoute).not.toContain("service: 'mindos'");
  });

  /*
   * Only invariants that guard a real failure mode live here. Export names,
   * file locations and exact code lines are checked by typecheck,
   * layering.test.ts and the behaviour tests, and pinning them as text only
   * made renames fail this file.
   */
  it('keeps the agent loop in the product runtime, never re-implemented in Web', () => {
    const webAgentFiles = [
      'packages/web/app/api/agent/_lib/turn-runner.ts',
      'packages/web/app/api/agent/_lib/turn-lane-native.ts',
      'packages/web/app/api/agent/_lib/turn-lane-acp.ts',
      'packages/web/app/api/agent/_lib/turn-runner-mindos-pi.ts',
      'packages/web/lib/agent/headless.ts',
    ];
    for (const file of webAgentFiles) {
      const source = readText(file);
      // Web drives core lanes; it must not open its own Pi session or retry loop.
      expect(source, file).not.toMatch(/from '@(mariozechner|earendil-works)\/pi-coding-agent'/);
      expect(source, file).not.toContain('createAgentSession');
      expect(source, file).not.toContain('DefaultResourceLoader');
      expect(source, file).not.toMatch(/const (ACP_)?MAX_RETRIES = /);
    }
    // Turn preparation is shared with the standalone server (agent/turn/prepare.ts).
    const turnRunner = readText('packages/web/app/api/agent/_lib/turn-runner.ts');
    expect(turnRunner).toContain('resolveMindosTurnMode');
    expect(turnRunner).toContain('composeMindosTurnPrompt');
  });

  it('dispatches a turn to the native lane first, then ACP, then the embedded agent', () => {
    const lane = readText('packages/web/app/api/agent/_lib/turn-runtime-lane.ts');
    const native = lane.indexOf('if (verifiedNativeRuntime)');
    const acp = lane.indexOf('if (selectedAcpAgent)');
    const pi = lane.lastIndexOf("kind: 'mindos-pi'");
    expect(native).toBeGreaterThan(-1);
    expect(native).toBeLessThan(acp);
    expect(acp).toBeLessThan(pi);
  });

  it('loads the Pi SDK through the bundler-proof native import', () => {
    // A static or plain dynamic import lets Next.js inline a webpack copy of
    // the SDK whose broken import.meta kills extension loading (no KB tools).
    expect(readText('packages/mindos/src/foundation/native-import.ts'))
      .toContain("new Function('specifier', 'return import(specifier)')");
    const piRuntime = readText('packages/mindos/src/agent/mindos-pi/runtime.ts');
    expect(piRuntime).toContain("import { nativeImport } from '../../foundation/native-import.js'");
    expect(piRuntime).not.toMatch(/^import\s*\{[^}]*\}\s*from '@earendil-works\/pi-coding-agent';/m);
  });
});
