import { defineRoutes, type MindosRouteMethod } from '../route-table.js';
import {
  OBSIDIAN_PLUGINS_CAPABILITY,
  OBSIDIAN_PLUGINS_UNAVAILABLE_MESSAGE,
  capabilityUnavailable,
} from '../host-capabilities.js';

/**
 * Obsidian compatibility and plugin surfaces (spec-product-server-route-parity,
 * group G). The plugin runtime executes community plugins inside the Web host's
 * Node process and is deliberately not ported, so these rows exist only to make
 * the Product Server answer 501 `capability_unavailable` instead of 404.
 *
 * The Next host keeps its own route files for these paths and never delegates
 * them here, so registering them does not change Web behaviour. The handler
 * ignores the request body: a client must learn "unavailable", not "bad JSON".
 */
const OBSIDIAN_ROUTES: Array<[string, string, MindosRouteMethod[]]> = [
  ['obsidian-plugins', '/api/obsidian-plugins', ['GET', 'POST']],
  ['obsidian-plugins.package', '/api/obsidian-plugins/package', ['GET']],
  ['obsidian-plugins.data', '/api/obsidian-plugins/data', ['GET', 'POST']],
  ['obsidian-plugins.vault', '/api/obsidian-plugins/vault', ['GET']],
  ['obsidian-plugins.markdown-code-blocks', '/api/obsidian-plugins/markdown-code-blocks', ['POST']],
  ['obsidian-plugins.markdown-post-processors', '/api/obsidian-plugins/markdown-post-processors', ['POST']],
  ['obsidian-plugins.native-query', '/api/obsidian-plugins/native-query', ['GET']],
  ['obsidian-plugins.settings', '/api/obsidian-plugins/settings', ['GET', 'POST']],
  ['obsidian-plugins.styles', '/api/obsidian-plugins/styles', ['GET']],
  ['obsidian-plugins.views', '/api/obsidian-plugins/views', ['GET']],
  ['obsidian.compat-report', '/api/obsidian/compat-report', ['GET']],
  ['obsidian.import', '/api/obsidian/import', ['POST']],
  ['plugins.catalog', '/api/plugins/catalog', ['GET']],
  ['plugins.surfaces', '/api/plugins/surfaces', ['GET']],
];

const unavailable = () => capabilityUnavailable(OBSIDIAN_PLUGINS_CAPABILITY, OBSIDIAN_PLUGINS_UNAVAILABLE_MESSAGE);

export const obsidianRoutes = defineRoutes(OBSIDIAN_ROUTES.flatMap(([id, path, methods]) => methods.map((method) => ({
  id: methods.length > 1 ? `${id}.${method.toLowerCase()}` : id,
  method,
  path,
  auth: 'required' as const,
  handler: unavailable,
}))));
