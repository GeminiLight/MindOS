#!/usr/bin/env node
/**
 * Measures the Web package and writes generated/inventory.js, the data behind
 * the architecture page's route explorer, page list and module drill-downs.
 *
 *   pnpm --filter @geminilight/mindos build   # core routes are read from dist
 *   node docs/architecture/measure.mjs
 *
 * Hand-written prose stays in data.js; everything countable comes from here,
 * so re-running this after a change keeps the page honest.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const web = join(repo, 'packages', 'web');

const git = (args, cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const isSource = (f) => /\.(ts|tsx|js|mjs)$/.test(f) && !/\.test\.|__tests__|\/generated\//.test(f);
const lines = (file) => readFileSync(file, 'utf8').split('\n').length - 1;
const webFiles = git(['ls-files'], web).split('\n').filter(isSource);

// ── Web API routes ──────────────────────────────────────────────────────
const routes = webFiles
  .filter((f) => /^app\/api\/.*route\.ts$/.test(f))
  .map((f) => {
    const src = readFileSync(join(web, f), 'utf8');
    const path = '/' + f.replace(/^app\//, '').replace(/\/route\.ts$/, '');
    const methods = [...new Set([...src.matchAll(/export (?:const|async function) (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]))];
    const delegated = src.includes('delegateToMindos(');
    const stream = /text\/event-stream|ReadableStream|createAgentTurnSseResponse|handleAgentSessionTurnRouteRequest/.test(src);
    return { path, methods, delegated, stream, domain: path.split('/')[2], loc: lines(join(web, f)) };
  })
  .sort((a, b) => a.path.localeCompare(b.path));

// ── Core route table (from the built product package) ────────────────────
const server = await import(pathToFileURL(join(repo, 'packages/mindos/dist/server/index.js')).href);
const coreRoutes = server.MINDOS_SERVER_ROUTES.map((r) => ({ id: r.id, method: r.method, path: r.path, auth: r.auth }));

// ── Pages: route → the component it renders ─────────────────────────────
const pages = webFiles
  .filter((f) => /^app\/(.*\/)?page\.tsx$/.test(f))
  .map((f) => {
    const src = readFileSync(join(web, f), 'utf8');
    const route = '/' + f.replace(/^app\/?/, '').replace(/\/?page\.tsx$/, '');
    const renders = [...src.matchAll(/^import (\w+) from '(@\/components\/[^']+|\.\/[^']+)'/gm)].map((m) => m[2].replace('@/components/', 'components/'));
    return { route: route === '/' ? '/' : route, renders, dev: route.startsWith('/dev'), loc: lines(join(web, f)) };
  })
  .sort((a, b) => a.route.localeCompare(b.route));

// ── Module drill-down: biggest files per directory ──────────────────────
const MODULE_DIRS = [
  'components/ask', 'components/chat', 'components/agents', 'components/echo', 'components/studio',
  'components/settings', 'components/setup', 'components/renderers', 'components/panels', 'components/file-tree',
  'components/inbox', 'components/changes', 'components/explore', 'components/shared', 'components/ui',
  'lib/obsidian-compat', 'lib/i18n', 'lib/core', 'lib/agent', 'lib/im', 'lib/a2a', 'lib/acp', 'lib/stores',
  'app/api/agent/_lib', 'hooks',
];
const modules = Object.fromEntries(MODULE_DIRS.map((dir) => {
  const files = webFiles.filter((f) => f.startsWith(dir + '/')).map((f) => ({ file: f.slice(dir.length + 1), loc: lines(join(web, f)) }));
  files.sort((a, b) => b.loc - a.loc);
  return [dir, { total: files.reduce((s, f) => s + f.loc, 0), count: files.length, top: files.slice(0, 12) }];
}));

// ── Client state: server event types and hooks ──────────────────────────
const eventsSrc = readFileSync(join(web, 'lib/server-events.ts'), 'utf8');
const eventTypes = [...eventsSrc.match(/SERVER_EVENT_TYPES = \[([\s\S]*?)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
const hooks = webFiles.filter((f) => /^hooks\/[^/]+\.tsx?$/.test(f)).map((f) => ({ name: f.slice(6).replace(/\.tsx?$/, ''), loc: lines(join(web, f)) }))
  .sort((a, b) => b.loc - a.loc);

// ── Product core: layers → submodules → files, imports, public subpaths ──
const coreSrc = join(repo, 'packages', 'mindos', 'src');
const CORE_LAYERS = ['server', 'agent', 'knowledge', 'retrieval', 'protocols', 'foundation'];
const ROOT_SUB = '(根文件)';
const coreFiles = git(['ls-files'], coreSrc).split('\n').filter(isSource).filter((f) => CORE_LAYERS.includes(f.split('/')[0]));
/** `agent/turn/x.ts` → `agent/turn`; files directly in a layer → `agent/(根文件)`. */
const subOf = (file) => {
  const parts = file.split('/');
  return parts.length > 2 ? `${parts[0]}/${parts[1]}` : `${parts[0]}/${ROOT_SUB}`;
};
const coreLoc = new Map(coreFiles.map((f) => [f, lines(join(coreSrc, f))]));
const resolveImport = (from, spec) => {
  if (!spec.startsWith('.')) return null;
  const base = join(dirname(from), spec).replace(/\\/g, '/').replace(/\.js$/, '');
  for (const candidate of [base + '.ts', base + '.tsx', base + '.js', base + '/index.ts', base]) if (coreLoc.has(candidate)) return candidate;
  return null;
};
const subEdges = new Map();
for (const file of coreFiles) {
  const src = readFileSync(join(coreSrc, file), 'utf8');
  const specs = [...src.matchAll(/(?:from\s+|import\s*\(\s*)'([^']+)'/g)].map((m) => m[1]);
  for (const spec of specs) {
    const target = resolveImport(file, spec);
    if (!target) continue;
    const a = subOf(file), b = subOf(target);
    if (a === b) continue;
    const key = `${a}\u0000${b}`;
    subEdges.set(key, (subEdges.get(key) || 0) + 1);
  }
}
const exportsMap = JSON.parse(readFileSync(join(repo, 'packages', 'mindos', 'package.json'), 'utf8')).exports;
const consumerFiles = ['web', 'desktop', 'mobile', 'browser-extension'].flatMap((pkg) =>
  git(['ls-files'], join(repo, 'packages', pkg)).split('\n').filter(isSource).map((f) => ({ pkg, src: readFileSync(join(repo, 'packages', pkg, f), 'utf8') })));
const subpaths = Object.entries(exportsMap).map(([key, value]) => {
  const target = typeof value === 'string' ? value : value.import || value.default || value.types || '';
  const srcFile = target.replace(/^\.\/dist\//, '').replace(/\.d\.ts$|\.js$/, '.ts');
  const name = '@geminilight/mindos' + key.slice(1);
  const pattern = new RegExp(`['"]${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}['"]`);
  const users = {};
  for (const c of consumerFiles) if (pattern.test(c.src)) users[c.pkg] = (users[c.pkg] || 0) + 1;
  const sub = coreLoc.has(srcFile) ? subOf(srcFile) : null;
  // Root barrels (src/agent.ts) belong to their layer; other root entries sit above the layers.
  const barrel = srcFile.replace(/\.ts$/, '');
  const layer = sub ? sub.split('/')[0] : CORE_LAYERS.includes(barrel) ? barrel : null;
  return { key, file: srcFile, sub, layer, users };
});
const coreSubs = {};
for (const file of coreFiles) {
  const sub = subOf(file);
  (coreSubs[sub] ||= { total: 0, count: 0, files: [] });
  coreSubs[sub].total += coreLoc.get(file);
  coreSubs[sub].count += 1;
  coreSubs[sub].files.push({ file: file.slice(sub.endsWith(ROOT_SUB) ? sub.split('/')[0].length + 1 : sub.length + 1), loc: coreLoc.get(file) });
}
for (const m of Object.values(coreSubs)) { m.files.sort((a, b) => b.loc - a.loc); m.top = m.files.slice(0, 14); delete m.files; }
const core = {
  layers: CORE_LAYERS.map((layer) => ({
    name: layer,
    loc: coreFiles.filter((f) => f.startsWith(layer + '/')).reduce((s, f) => s + coreLoc.get(f), 0),
    subs: Object.entries(coreSubs).filter(([id]) => id.startsWith(layer + '/')).map(([id, m]) => ({ id, loc: m.total })).sort((a, b) => b.loc - a.loc),
  })),
  subs: coreSubs,
  edges: [...subEdges].map(([key, count]) => { const [from, to] = key.split('\u0000'); return { from, to, count }; }),
  subpaths,
};

// ── Packages and oversized files across the repo ─────────────────────────
const PACKAGES = [['Web', 'packages/web'], ['产品核心', 'packages/mindos/src'], ['CLI', 'packages/mindos/bin'], ['Desktop', 'packages/desktop'], ['Mobile', 'packages/mobile'], ['浏览器扩展', 'packages/browser-extension']];
const isGeneratedCopy = (f) => /(^|\/)(dist|_standalone|\.next|node_modules)\//.test(f);
/** i18n message tables are long by nature, not by design; the size rule does not target them. */
const isMessageTable = (f) => /\/i18n\/(messages-|modules\/)/.test(f);
const packageLoc = PACKAGES.map(([name, dir]) => {
  const files = git(['ls-files', dir]).split('\n').filter(isSource).filter((f) => !isGeneratedCopy(f) && !f.startsWith('packages/mindos/packages/'));
  return { name, dir, loc: files.reduce((s, f) => s + lines(join(repo, f)), 0), files };
});
const largeFiles = packageLoc.flatMap((p) => p.files.map((f) => ({ file: f, loc: lines(join(repo, f)) })))
  .filter((f) => f.loc > 1000 && !isMessageTable(f.file)).sort((a, b) => b.loc - a.loc);
const packages = packageLoc.map(({ name, dir, loc }) => ({ name, dir, loc }));

const inventory = {
  commit: git(['rev-parse', '--short=8', 'HEAD']),
  routes, coreRoutes, pages, modules, eventTypes, hooks, core, packages, largeFiles,
  summary: {
    routes: routes.length,
    delegated: routes.filter((r) => r.delegated).length,
    coreRoutes: coreRoutes.length,
    pages: pages.length,
    devPages: pages.filter((p) => p.dev).length,
    hooks: hooks.length,
    coreSubs: Object.keys(coreSubs).length,
    subpaths: subpaths.length,
    largeFiles: largeFiles.length,
  },
};

mkdirSync(join(here, 'generated'), { recursive: true });
writeFileSync(
  join(here, 'generated', 'inventory.js'),
  `// Generated by docs/architecture/measure.mjs at ${inventory.commit}. Do not edit by hand.\n` +
  `const INVENTORY = ${JSON.stringify(inventory)};\n`,
);
console.log(inventory.summary);
