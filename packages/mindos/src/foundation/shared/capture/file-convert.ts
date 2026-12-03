/**
 * Import-format rules shared by the import UI (allowed extensions) and the
 * `/api/file/import` handler (name sanitising, text → markdown conversion).
 * Kept free of Node modules so client bundles can import it.
 */

/** `path.extname` for a bare file name: the last `.suffix`, ignoring a leading dot. */
function extname(name: string): string {
  const base = basename(name);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}

function basename(name: string): string {
  return name.replace(/\\/g, '/').split('/').pop() ?? '';
}

function basenameWithoutExt(name: string, ext: string): string {
  const base = basename(name);
  return ext && base.endsWith(ext) && base !== ext ? base.slice(0, -ext.length) : base;
}

export const ALLOWED_IMPORT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml', '.html', '.htm', '.pdf',
  '.doc', '.docx', '.docm', '.xls', '.xlsx', '.ppt', '.pptx',
  '.png', '.jpg', '.jpeg', '.webp', '.gif',
]);

export interface ConvertResult {
  content: string;
  originalName: string;
  targetName: string;
  metadata?: Record<string, string>;
}

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export function sanitizeFileName(name: string): string {
  let base = name.replace(/\\/g, '/').split('/').pop() ?? '';
  base = base.replace(/\.\./g, '').replace(/^\/+/, '');
  base = base.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-');
  base = base.replace(/-{2,}/g, '-');
  base = base.replace(/^[-\s]+|[-\s]+$/g, '');
  base = base.replace(/[. ]+$/g, '');
  if (WINDOWS_RESERVED_NAME.test(base)) base = `_${base}`;
  return base || 'imported-file';
}

export function titleFromFileName(name: string): string {
  const ext = extname(name);
  const stem = (ext ? name.slice(0, -ext.length) : name).replace(/^\.+/, '');
  const words = stem.replace(/[-_]+/g, ' ').trim().split(/\s+/);
  if (words.length === 0 || (words.length === 1 && !words[0])) return 'Untitled';
  return words.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function convertToMarkdown(fileName: string, rawContent: string): ConvertResult {
  const originalName = fileName;
  const ext = extname(fileName).toLowerCase();
  const stem = basenameWithoutExt(fileName, ext) || 'note';
  const title = titleFromFileName(fileName);

  if (ext === '.md' || ext === '.markdown') {
    return { content: rawContent, originalName, targetName: sanitizeFileName(fileName) };
  }

  if (ext === '.csv' || ext === '.tsv' || ext === '.json') {
    return { content: rawContent, originalName, targetName: sanitizeFileName(fileName) };
  }

  if (ext === '.txt') {
    return {
      content: `# ${title}\n\n${rawContent}`,
      originalName,
      targetName: sanitizeFileName(`${stem}.md`),
    };
  }

  if (ext === '.yaml' || ext === '.yml') {
    return {
      content: `# ${title}\n\n\`\`\`yaml\n${rawContent}\n\`\`\`\n`,
      originalName,
      targetName: sanitizeFileName(`${stem}.md`),
    };
  }

  if (ext === '.html' || ext === '.htm') {
    const text = stripHtmlTags(rawContent);
    return {
      content: `# ${title}\n\n${text}\n`,
      originalName,
      targetName: sanitizeFileName(`${stem}.md`),
    };
  }

  if (ext === '.xml') {
    return {
      content: `# ${title}\n\n\`\`\`xml\n${rawContent}\n\`\`\`\n`,
      originalName,
      targetName: sanitizeFileName(`${stem}.md`),
    };
  }

  return {
    content: `# ${title}\n\n${rawContent}`,
    originalName,
    targetName: sanitizeFileName(`${stem}.md`),
  };
}
