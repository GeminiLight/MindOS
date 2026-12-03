import { KNOWLEDGE_WRITE_MAX_BODY_BYTES } from '../body.js';
import { handleDreamingGet, handleDreamingPost } from '../handlers/dreaming.js';
import { handleExportGet } from '../handlers/export.js';
import { handleFileImportPost } from '../handlers/file-import.js';
import { handleInboxClipPost } from '../handlers/inbox-clip.js';
import { handleLintGet } from '../handlers/lint.js';
import { defineRoutes } from '../route-table.js';

/**
 * Content ingestion and maintenance: web clipping and file import into the
 * mind root, export (single file or zipped space), lint and the review-first
 * Dreaming pass. All require auth like every other knowledge route; the
 * browser extension sends the bearer token.
 */
export const contentRoutes = defineRoutes([
  { id: 'inbox.clip', method: 'POST', path: '/api/inbox/clip', auth: 'required',
    handler: async ({ readJsonBody, services }) => handleInboxClipPost(await readJsonBody(), services) },
  { id: 'file.import', method: 'POST', path: '/api/file/import', auth: 'required',
    handler: async ({ readJsonBody, services }) => handleFileImportPost(await readJsonBody(KNOWLEDGE_WRITE_MAX_BODY_BYTES), services) },
  { id: 'export', method: 'GET', path: '/api/export', auth: 'required',
    handler: ({ query, signal, services }) => handleExportGet(query, signal, services) },
  { id: 'lint', method: 'GET', path: '/api/lint', auth: 'required',
    handler: ({ query, services }) => handleLintGet(query, services) },
  { id: 'dreaming', method: 'GET', path: '/api/dreaming', auth: 'required',
    handler: ({ services }) => handleDreamingGet(services) },
  // A missing or malformed body runs an unscoped pass, as the Web route always did.
  { id: 'dreaming.run', method: 'POST', path: '/api/dreaming', auth: 'required',
    handler: async ({ readJsonBody, services }) => handleDreamingPost(await readJsonBody().catch(() => ({})), services) },
]);
