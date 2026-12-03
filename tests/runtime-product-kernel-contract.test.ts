import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const mindosDir = resolve(root, 'packages/mindos');
const ignoredDirs = new Set([
  'node_modules',
  'dist',
  '.turbo',
  'coverage',
  '_standalone',
  'apps',
  'packages',
  'scripts',
  'assets',
  'skills',
  'templates',
]);

function listFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (ignoredDirs.has(entry.name)) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(abs));
      continue;
    }
    if (entry.isFile()) out.push(abs);
  }

  return out.sort();
}

function read(relativePath: string): string {
  return readFileSync(resolve(root, relativePath), 'utf8');
}

describe('MindOS runtime product kernel contract', () => {
  it('provides the product main package as a nested workspace package', () => {
    const manifestPath = resolve(mindosDir, 'package.json');
    expect(existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      name?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      exports?: Record<string, unknown>;
      scripts?: Record<string, string>;
    };

    expect(manifest.name).toBe('@geminilight/mindos');
    expect(manifest.scripts?.build).toBe('tsc && node ../../scripts/copy-mindos-agent-assets.mjs && node ../../scripts/build-cli-bundles.mjs && pnpm run build:protocols');
    expect(manifest.scripts?.['build:protocols']).toBe('node ../../scripts/build-product-protocols.mjs');
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([
      '@anthropic-ai/sdk',
      '@earendil-works/pi-agent-core',
      '@earendil-works/pi-ai',
      '@earendil-works/pi-coding-agent',
      // Product Server and MCP HTTP transport run on Hono over node:http
      '@hono/node-server',
      '@modelcontextprotocol/sdk',
      // /api/inbox/clip: article extraction (Readability over jsdom) → markdown (turndown)
      '@mozilla/readability',
      // kb-tools value-imports TypeBox at runtime (Wave 3, agent-core consolidation)
      '@sinclair/typebox',
      // Parse generated page programs without evaluating them in the server.
      'acorn',
      // /api/export zip and zip-html archives
      'archiver',
      // bin/lib/sync.js (sync daemon) imports it dynamically; the platform-package
      // closure resolves dependencies from packages/mindos, so it stays declared here.
      'chokidar',
      // Shared bounded line diff for tools and browser change previews.
      'diff',
      'hono',
      // Markdown frontmatter parse/serialise (foundation/markdown)
      'js-yaml',
      'jsdom',
      // JSONC agent configs (spec-core-consolidation): comment-preserving reads/writes
      'jsonc-parser',
      // .mindosignore / permission globs (spec-core-consolidation)
      'papaparse',
      'picomatch',
      // /api/export markdown → standalone HTML
      'remark',
      'remark-gfm',
      'remark-html',
      'turndown',
      'zod',
    ]);
    expect(manifest.devDependencies).not.toHaveProperty('@anthropic-ai/claude-agent-sdk');
    expect(Object.keys(manifest.exports ?? {}).sort()).toEqual([
      '.',
      './agent',
      './agent/agent-run-context',
      './agent/assistants',
      './agent/bridges',
      './agent/bridges/runtime-permission-bridge',
      './agent/bridges/user-question-bridge',
      './agent/capsules',
      './agent/capsules/store',
      './agent/config/preview',
      './agent/global-state',
      './agent/ledger',
      './agent/ledger/run-cancellation',
      './agent/ledger/run-ledger',
      './agent/mindos-pi',
      './agent/mindos-pi/extension',
      './agent/mindos-pi/extension/kb-extension',
      './agent/mindos-pi/permission',
      './agent/mode',
      './agent/permission',
      './agent/prompt',
      './agent/runtime',
      './agent/runtime/adapters',
      './agent/runtime/adapters/mindos',
      './agent/runtime/adapters/session-transcripts',
      './agent/runtime/runtime-env',
      './agent/runtime/runtime-errors',
      './agent/stream',
      './agent/stream/stream-consumer',
      './agent/subagent',
      './agent/subagent/subagent-ledger-extension',
      './agent/tool',
      './agent/tool/capability-registry',
      './agent/tool/kb-tools',
      './agent/tool/line-diff',
      './agent/turn',
      './agent/turn/attachment-limits',
      './agent/turn/retry-policy',
      './agent/turn/session-context',
      './agent/turn/ui-events',
      './agent/turn/ui-messages',
      './capabilities',
      './cli',
      './cli-shim',
      './client',
      './client-types',
      './foundation',
      // Browser-safe slices of foundation; the barrel itself is server-side.
      './foundation/canvas',
      './foundation/capture',
      './foundation/markdown',
      './foundation/security/redaction',
      './foundation/security/web-session-cookie',
      './intelligence',
      './knowledge',
      './knowledge/branch-replay',
      './knowledge/branch-replay/store',
      './knowledge/echo',
      // Browser-safe Echo card types and label helpers (used by client components).
      './knowledge/echo/cards',
      './knowledge/views',
      './plugin',
      './protocols',
      './protocols/acp',
      './provider-presets',
      './retrieval',
      './server',
      './server/projections/*',
      // Browser-safe skills.sh catalog shaping (the Explore page and /api/skill-market/search share it).
      './skill-market',
      './tool',
    ]);
  });

  it('exports the file-backed views domain from the product package', () => {
    const manifest = JSON.parse(read('packages/mindos/package.json'));
    expect(manifest.exports['./knowledge/views']).toEqual({
      types: './dist/knowledge/views/index.d.ts',
      import: './dist/knowledge/views/index.js',
    });
    expect(existsSync(resolve(mindosDir, 'src/knowledge/views/index.ts'))).toBe(true);
    expect(read('packages/web/lib/views/api.ts')).toContain('@geminilight/mindos/knowledge/views');
  });

  it('does not let the product main package depend on Web, React, Next, or protocol hosts', () => {
    const forbidden = [
      /from ['"](?:@\/|apps\/web|next(?:\/|['"])|react(?:\/|['"]))/,
      /require\(['"](?:@\/|apps\/web|next(?:\/|['"])|react(?:\/|['"]))/,
      /@mindos\/(?:acp|mcp-server)/,
    ];

    for (const file of listFiles(mindosDir).filter((entry) => /\.[cm]?[jt]sx?$/.test(entry))) {
      const source = readFileSync(file, 'utf8');
      for (const pattern of forbidden) {
        expect(source, file).not.toMatch(pattern);
      }
    }
  });

  it('makes Web file routes use the product server facade without duplicate local kernels', () => {
    const fileRoute = read('packages/web/app/api/file/route.ts');
    const fileRouteTable = read('packages/mindos/src/server/routes/files.ts');
    const webSecurity = read('packages/web/lib/core/security.ts');

    expect(fileRoute).toContain("delegateToMindos('POST', '/api/file')");
    expect(fileRouteTable).toContain('handleFilePost');
    expect(existsSync(resolve(root, 'packages/web/app/api/file/operation-kernel.ts'))).toBe(false);
    expect(existsSync(resolve(root, 'packages/web/app/api/file/handlers.ts'))).toBe(false);

    expect(webSecurity).toContain("from '@geminilight/mindos/foundation'");
    expect(webSecurity).not.toContain("from '@geminilight/mindos'");
    expect(webSecurity).not.toContain("from '@mindos/security'");
  });

  it('makes the CLI consume product command grouping from the main package', () => {
    const cli = read('packages/mindos/bin/cli.js');
    const cliRuntime = read('packages/mindos/src/cli-runtime.js');
    const productCli = read('packages/mindos/src/cli.js');

    expect(cli).toContain("from '../src/cli-runtime.js'");
    expect(cliRuntime).toContain("from './cli.js'");
    expect(cliRuntime).toContain('MINDOS_CORE_COMMANDS');
    expect(cliRuntime).toContain('MINDOS_ADDITIONAL_COMMANDS');
    expect(cliRuntime).toContain('createCommandRegistry');

    expect(productCli).toContain('MINDOS_CORE_COMMANDS');
    expect(productCli).toContain('MINDOS_ADDITIONAL_COMMANDS');
    expect(productCli).not.toMatch(/from ['"](?:@\/|apps\/web|next(?:\/|['"])|react(?:\/|['"]))/);
  });

  it('does not keep a separate CLI workspace competing with the product CLI', () => {
    const productPkg = JSON.parse(read('packages/mindos/package.json')) as {
      bin?: Record<string, string>;
      files?: string[];
    };
    const rootPkg = JSON.parse(read('package.json')) as {
      scripts?: Record<string, string>;
    };

    expect(existsSync(resolve(root, 'packages/cli'))).toBe(false);
    expect(productPkg.bin).toEqual({ mindos: 'bin/mindos-shim.cjs' });
    expect(productPkg.files).toContain('bin/mindos-shim.cjs');
    expect(rootPkg.scripts?.dev).toContain('packages/mindos/bin/cli.js dev');
    expect(rootPkg.scripts?.build).toContain('packages/mindos/bin/cli.js build');
  });

  it('owns foundation and knowledge capabilities behind product subpath exports', () => {
    const foundation = read('packages/mindos/src/foundation.ts');
    const intelligence = read('packages/mindos/src/intelligence.ts');
    const knowledge = read('packages/mindos/src/knowledge.ts');
    const capabilities = read('packages/mindos/src/capabilities.ts');

    expect(foundation).toContain("from './foundation/shared/index.js'");
    expect(foundation).toContain("from './foundation/errors/index.js'");
    // The unused v1 scaffold (DI container, config loader, logger) was retired.
    expect(foundation).not.toContain("from './foundation/core/index.js'");
    expect(foundation).not.toContain("from './foundation/config/index.js'");
    expect(foundation).not.toContain("from './foundation/logger/index.js'");
    expect(foundation).toContain("from './foundation/permissions/index.js'");
    expect(foundation).toContain("from './foundation/security/index.js'");

    // The unused IFileSystem storage and SpaceManager were retired; the live
    // stores are the server handlers.
    expect(knowledge).not.toContain("from './knowledge/storage/index.js'");
    expect(knowledge).not.toContain("from './knowledge/spaces/index.js'");
    // The unused regex LinkIndex was retired; link graphs live in server/link-index.ts.
    expect(knowledge).not.toContain("from './knowledge/graph/index.js'");
    expect(knowledge).toContain("from './knowledge/audit/index.js'");
    expect(knowledge).toContain("from './knowledge/git/index.js'");
    expect(knowledge).toContain("from './knowledge/knowledge-ops/index.js'");

    expect(intelligence).toContain("from './intelligence/index.js'");
    expect(intelligence).toContain("storage and audit stay in knowledge");

    expect(capabilities).toContain("domain: 'foundation'");
    expect(capabilities).toContain("domain: 'knowledge'");
    expect(capabilities).toContain("domain: 'intelligence'");
    expect(capabilities).toContain("domain: 'retrieval'");
    expect(capabilities).toContain("domain: 'protocols'");
    expect(capabilities).toContain("owner: '@geminilight/mindos'");
  });

  it('does not depend on internalized foundation or knowledge workspace packages', () => {
    const manifest = JSON.parse(read('packages/mindos/package.json')) as {
      dependencies?: Record<string, string>;
    };
    const source = listFiles(resolve(root, 'packages/mindos/src'))
      .filter((entry) => /\.[cm]?[jt]sx?$/.test(entry))
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');

    expect(Object.keys(manifest.dependencies ?? {}).filter((dep) => dep.startsWith('@mindos/'))).toEqual([]);
    expect(source).not.toMatch(/from ['"]@mindos\/(?:shared|errors|core|config|logger|permissions|security|storage|spaces|graph|audit|git|knowledge-ops)['"]/);
    expect(existsSync(resolve(root, 'packages/foundation'))).toBe(false);
    expect(existsSync(resolve(root, 'packages/knowledge'))).toBe(false);
  });

  it('keeps retrieval optional and protocols as thin hosts owned by the product package', () => {
    const retrieval = read('packages/mindos/src/retrieval.ts');
    const protocols = read('packages/mindos/src/protocols.ts');
    const capabilities = read('packages/mindos/src/capabilities.ts');

    // Retrieval's optional load mode is declared once, in the capability contract.
    expect(capabilities).toMatch(/domain: 'retrieval',[\s\S]*?loadMode: 'optional'/);
    expect(retrieval).not.toMatch(/from ['"]@mindos\/(?:api|indexer|search|vector)['"]/);

    expect(protocols).toContain("productLogicOwner: '@geminilight/mindos'");
    expect(protocols).toContain("transportRole: 'host'");
    expect(protocols).not.toContain('hostPackageRole');
    expect(protocols).not.toMatch(/from ['"]@mindos\/(?:acp|mcp-server)['"]/);
  });
});
