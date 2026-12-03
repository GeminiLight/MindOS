import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { resolveExistingSafe } from '../../foundation/security/index.js';
import { errorResponse, errorStatus, json, type MindosServerResponse } from '../response.js';
import type { MindosHttpServices } from '../services.js';

/**
 * `GET /api/export`: one file as markdown or standalone HTML, or a directory
 * as a streamed zip (`zip`, or `zip-html` with markdown converted). remark
 * and archiver load on first export so they never weigh on server startup.
 */

/** Convert wiki-links [[target]] → relative HTML links */
export function convertWikiLinks(content: string, _currentPath: string): string {
  return content.replace(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (_match, target: string, display?: string) => {
    const label = display ?? target;
    const href = target.replace(/\s+/g, '%20');
    return `<a href="${href}.html">${label}</a>`;
  });
}

/** Convert markdown to a complete standalone HTML document */
export async function markdownToHTML(content: string, title: string, currentPath = ''): Promise<string> {
  // Convert wiki-links first
  const processed = convertWikiLinks(content, currentPath);

  const [{ remark }, { default: remarkGfm }, { default: remarkHtml }] = await Promise.all([
    import('remark'),
    import('remark-gfm'),
    import('remark-html'),
  ]);
  const result = await remark()
    .use(remarkGfm)
    .use(remarkHtml, { sanitize: false })
    .process(processed);

  const body = String(result);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      max-width: 720px;
      margin: 2rem auto;
      padding: 0 1.5rem;
      line-height: 1.7;
      color: #1a1a1a;
      background: #fff;
    }
    @media (prefers-color-scheme: dark) {
      body { color: #e0e0e0; background: #1a1a1a; }
      a { color: #6eb5ff; }
      code { background: #2a2a2a; }
      pre { background: #2a2a2a; }
      blockquote { border-color: #444; }
      table, th, td { border-color: #444; }
    }
    h1 { font-size: 1.8rem; font-weight: 700; margin: 2rem 0 1rem; border-bottom: 1px solid #eee; padding-bottom: 0.3rem; }
    h2 { font-size: 1.4rem; font-weight: 600; margin: 1.5rem 0 0.8rem; }
    h3 { font-size: 1.15rem; font-weight: 600; margin: 1.2rem 0 0.5rem; }
    a { color: #0066cc; text-decoration: none; }
    a:hover { text-decoration: underline; }
    code { font-family: 'SF Mono', Menlo, monospace; font-size: 0.875em; background: #f5f5f5; padding: 0.15em 0.4em; border-radius: 3px; }
    pre { background: #f5f5f5; padding: 1rem; border-radius: 6px; overflow-x: auto; }
    pre code { background: none; padding: 0; }
    blockquote { margin: 1rem 0; padding: 0.5rem 1rem; border-left: 3px solid #ddd; color: #666; }
    table { border-collapse: collapse; width: 100%; margin: 1rem 0; }
    th, td { border: 1px solid #ddd; padding: 0.5rem 0.75rem; text-align: left; }
    th { background: #f8f8f8; font-weight: 600; }
    img { max-width: 100%; height: auto; border-radius: 4px; }
    hr { border: none; border-top: 1px solid #eee; margin: 2rem 0; }
    ul, ol { padding-left: 1.5rem; }
    li { margin: 0.25rem 0; }
    .task-list-item { list-style: none; margin-left: -1.5rem; }
    .task-list-item input { margin-right: 0.5rem; }
    @media print {
      body { max-width: 100%; margin: 0; padding: 1rem; }
      a { color: inherit; text-decoration: underline; }
    }
  </style>
</head>
<body>
${body}
<footer style="margin-top:3rem;padding-top:1rem;border-top:1px solid #eee;font-size:0.75rem;color:#999;">
  Exported from MindOS
</footer>
</body>
</html>`;
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export interface ExportFileEntry {
  /** Path inside the exported directory, used as the archive entry name. */
  relativePath: string;
  /** Absolute on-disk path for streaming the entry into the archive. */
  absPath: string;
}

/**
 * Collect all exportable files in a directory tree.
 *
 * Returns paths only. Contents are streamed by the caller (archiver reads the
 * file lazily) so exporting a large space never holds every file in memory.
 * Unreadable files are skipped up front so they cannot fail the archive later.
 */
export function collectExportFiles(mindRoot: string, dirPath: string): ExportFileEntry[] {
  const fullDir = resolveExistingSafe(mindRoot, dirPath);
  if (!fs.existsSync(fullDir) || !fs.statSync(fullDir).isDirectory()) return [];

  const results: ExportFileEntry[] = [];
  const SKIP = new Set(['INSTRUCTION.md', '.DS_Store']);

  function walk(dir: string, prefix: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entry.name.endsWith('.md') || entry.name.endsWith('.csv')) {
        try {
          fs.accessSync(fullPath, fs.constants.R_OK);
        } catch {
          continue; // skip unreadable
        }
        results.push({ relativePath: relPath, absPath: fullPath });
      }
    }
  }

  walk(fullDir, '');
  return results;
}

const EXPORT_FORMATS = new Set(['md', 'html', 'zip', 'zip-html']);

function attachmentHeaders(contentType: string, fileName: string): Record<string, string> {
  return {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${encodeURIComponent(fileName)}"`,
  };
}

function readMindFile(mindRoot: string, filePath: string): string {
  return fs.readFileSync(resolveExistingSafe(mindRoot, filePath), 'utf-8');
}

/**
 * Errors that carry an HTTP status (path rejections: 403) answer with it;
 * anything else is rethrown so the host's error policy decides how much of
 * the message to expose (the Web host hides 5xx details in production).
 */
function exportErrorResponse(error: unknown): MindosServerResponse<{ error: string }> {
  if (errorStatus(error)) return errorResponse(error);
  throw error;
}

export async function handleExportGet(
  query: URLSearchParams,
  signal: AbortSignal,
  services: Pick<MindosHttpServices, 'mindRoot'>,
): Promise<MindosServerResponse<unknown>> {
  const filePath = query.get('path');
  const format = query.get('format') ?? 'md';

  if (!filePath) {
    return json({ error: 'Missing path parameter' }, { status: 400 });
  }
  if (!EXPORT_FORMATS.has(format)) {
    return json({ error: `Invalid format: ${format}. Use: ${[...EXPORT_FORMATS].join(', ')}` }, { status: 400 });
  }
  // Absolute paths are never valid API inputs; traversal is handled by resolveExistingSafe().
  if (path.isAbsolute(filePath) || path.win32.isAbsolute(filePath)) {
    return json({ error: 'Invalid path' }, { status: 400 });
  }

  const mindRoot = services.mindRoot;
  try {
    if (format === 'md') {
      const content = readMindFile(mindRoot, filePath);
      return { status: 200, body: new TextEncoder().encode(content), headers: attachmentHeaders('text/markdown; charset=utf-8', path.basename(filePath)) };
    }

    if (format === 'html') {
      const content = readMindFile(mindRoot, filePath);
      const html = await markdownToHTML(content, path.basename(filePath, '.md'), filePath);
      const fileName = `${path.basename(filePath, '.md')}.html`;
      return { status: 200, body: new TextEncoder().encode(html), headers: attachmentHeaders('text/html; charset=utf-8', fileName) };
    }

    const files = collectExportFiles(mindRoot, filePath);
    if (files.length === 0) {
      return json({ error: 'No exportable files found' }, { status: 404 });
    }
    const date = new Date().toISOString().slice(0, 10);
    const zipName = `${path.basename(filePath)}-${date}.zip`;
    const passThrough = await streamZipArchive(files, format as 'zip' | 'zip-html', signal);
    return {
      status: 200,
      body: Readable.toWeb(passThrough) as ReadableStream<Uint8Array>,
      headers: attachmentHeaders('application/zip', zipName),
    };
  } catch (error) {
    return exportErrorResponse(error);
  }
}

/**
 * Build the zip as a stream. Plain entries are handed to archiver by path so it
 * reads each file lazily instead of buffering the whole space first; zip-html
 * still converts one markdown file at a time. A client disconnect (`signal`)
 * aborts the archive so no more disk reads or compression happen for a
 * response nobody will receive.
 */
async function streamZipArchive(
  files: ExportFileEntry[],
  format: 'zip' | 'zip-html',
  signal: AbortSignal,
): Promise<PassThrough> {
  const { default: archiver } = await import('archiver');
  const archive = archiver('zip', { zlib: { level: 6 } });
  const passThrough = new PassThrough();
  archive.on('error', (err) => passThrough.destroy(err));
  archive.pipe(passThrough);

  const abortArchive = () => { archive.abort(); };
  if (signal.aborted) {
    abortArchive();
    return passThrough;
  }
  signal.addEventListener('abort', abortArchive, { once: true });
  passThrough.once('close', () => signal.removeEventListener('abort', abortArchive));

  for (const file of files) {
    if (signal.aborted) break;
    if (format === 'zip-html' && file.relativePath.endsWith('.md')) {
      const content = await fsp.readFile(file.absPath, 'utf-8');
      if (signal.aborted) break;
      const html = await markdownToHTML(content, path.basename(file.relativePath, '.md'), file.relativePath);
      if (signal.aborted) break;
      archive.append(html, { name: file.relativePath.replace(/\.md$/, '.html') });
    } else {
      archive.file(file.absPath, { name: file.relativePath });
    }
  }

  if (!signal.aborted) {
    // Rejections are already surfaced through the 'error' listener above.
    archive.finalize().catch(() => { /* handled via 'error' */ });
  }
  return passThrough;
}
