import fs from 'node:fs';
import path from 'node:path';
import { convertToMarkdown, sanitizeFileName } from '../../foundation/shared/capture/file-convert.js';
import { resolveExistingSafe } from '../../foundation/security/index.js';
import { json, type MindosServerResponse } from '../response.js';
import type { MindosHttpServices } from '../services.js';
import { organizeAfterImport } from './organize.js';

/**
 * `POST /api/file/import`: writes up to 20 uploaded files into the mind root
 * (optionally under `targetSpace`). Text formats are converted to markdown,
 * binaries are written raw; name conflicts are skipped, overwritten or
 * renamed (`a-1.md`). Organize (change log + space README bullets) is
 * best-effort. Per-file failures are reported, never thrown.
 */

const MAX_FILES = 20;
const MAX_CONTENT_LENGTH = 5 * 1024 * 1024;

/** File extensions that are binary and should be written as raw buffers, not text. */
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico',
  '.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac',
  '.mp4', '.webm', '.mov', '.mkv',
  '.pdf',
  '.doc', '.docx', '.docm',
  '.xls', '.xlsx',
  '.ppt', '.pptx',
]);

type ConflictMode = 'skip' | 'rename' | 'overwrite';

type ImportRequest = {
  files: Array<{
    name: string;
    content: string;
    encoding?: 'text' | 'base64';
  }>;
  targetSpace?: string;
  organize?: boolean;
  conflict?: ConflictMode;
};

export type FileImportPayload = {
  created: Array<{ original: string; path: string }>;
  skipped: Array<{ name: string; reason: string }>;
  errors: Array<{ name: string; error: string }>;
  updatedFiles: string[];
};

function isBinaryFile(name: string): boolean {
  return BINARY_EXTENSIONS.has(path.extname(name).toLowerCase());
}

function normalizeTargetSpace(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '').trim();
}

function decodeBase64Buffer(content: string): Buffer {
  const normalized = content.replace(/\s/g, '');
  if (
    normalized.length % 4 === 1 ||
    /[^A-Za-z0-9+/=]/.test(normalized) ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized)
  ) {
    throw new Error('Invalid base64 content');
  }
  return Buffer.from(normalized, 'base64');
}

function decodeFileContent(encoding: 'text' | 'base64', content: string, sanitizedName: string): string {
  if (encoding !== 'base64') return content;
  const buf = decodeBase64Buffer(content);
  return sanitizedName.toLowerCase().endsWith('.pdf') ? buf.toString('latin1') : buf.toString('utf-8');
}

function resolveUniquePath(
  mindRoot: string,
  relPath: string,
  conflict: ConflictMode,
): { relPath: string; resolved: string; skipped?: string } {
  let rel = relPath.replace(/\\/g, '/');
  let resolved = resolveExistingSafe(mindRoot, rel);
  if (!fs.existsSync(resolved)) return { relPath: rel, resolved };
  if (conflict === 'skip') return { relPath: rel, resolved, skipped: 'file exists' };
  if (conflict === 'overwrite') return { relPath: rel, resolved };
  let n = 0;
  while (fs.existsSync(resolved)) {
    n += 1;
    const dir = path.posix.dirname(rel);
    const base = path.posix.basename(rel);
    const ext = path.posix.extname(base);
    const stem = ext ? base.slice(0, -ext.length) : base;
    const newBase = `${stem}-${n}${ext}`;
    rel = dir && dir !== '.' ? path.posix.join(dir, newBase) : newBase;
    resolved = resolveExistingSafe(mindRoot, rel);
  }
  return { relPath: rel, resolved };
}

type FileImportServices = Pick<MindosHttpServices, 'mindRoot' | 'knowledgeWrites'>;

export function handleFileImportPost(
  body: unknown,
  services: FileImportServices,
): MindosServerResponse<FileImportPayload | { error: string }> {
  const mindRoot = services.mindRoot.trim();
  if (!mindRoot) {
    return json({ error: 'MIND_ROOT is not configured' }, { status: 400 });
  }
  if (!body || typeof body !== 'object') {
    return json({ error: 'Invalid request body' }, { status: 400 });
  }

  const reqBody = body as ImportRequest;
  if (!Array.isArray(reqBody.files)) {
    return json({ error: 'files must be an array' }, { status: 400 });
  }
  if (reqBody.files.length > MAX_FILES) {
    return json({ error: `At most ${MAX_FILES} files per request` }, { status: 400 });
  }

  const targetSpaceNorm = normalizeTargetSpace(reqBody.targetSpace);
  const organize = reqBody.organize !== false;
  const conflict: ConflictMode =
    reqBody.conflict === 'skip' || reqBody.conflict === 'overwrite' || reqBody.conflict === 'rename'
      ? reqBody.conflict
      : 'rename';

  const result: FileImportPayload = { created: [], skipped: [], errors: [], updatedFiles: [] };
  const createdPaths: string[] = [];

  const writeEntry = (originalName: string, targetName: string, data: Buffer | string) => {
    const relPath = targetSpaceNorm ? path.posix.join(targetSpaceNorm, targetName) : targetName;
    const { relPath: finalRel, resolved, skipped } = resolveUniquePath(mindRoot, relPath, conflict);
    if (skipped) {
      result.skipped.push({ name: originalName, reason: skipped });
      return;
    }
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    if (typeof data === 'string') fs.writeFileSync(resolved, data, 'utf-8');
    else fs.writeFileSync(resolved, data);
    result.created.push({ original: originalName, path: finalRel });
    createdPaths.push(finalRel);
  };

  for (const entry of reqBody.files) {
    const originalName = typeof entry?.name === 'string' ? entry.name : '';
    try {
      if (typeof entry?.name !== 'string' || typeof entry?.content !== 'string') {
        result.errors.push({ name: originalName || '(unknown)', error: 'name and content must be strings' });
        continue;
      }
      if (!entry.name.trim()) {
        result.errors.push({ name: '(empty)', error: 'name must not be empty' });
        continue;
      }
      if (entry.content.length > MAX_CONTENT_LENGTH) {
        result.errors.push({ name: entry.name, error: `content exceeds ${MAX_CONTENT_LENGTH} characters` });
        continue;
      }

      const sanitized = sanitizeFileName(entry.name);
      const encoding = entry.encoding === 'base64' ? 'base64' : 'text';

      // Binary files (images, audio, video, PDF): write raw buffer, skip text conversion.
      if (encoding === 'base64' && isBinaryFile(sanitized)) {
        writeEntry(entry.name, sanitized, decodeBase64Buffer(entry.content));
        continue;
      }

      const converted = convertToMarkdown(sanitized, decodeFileContent(encoding, entry.content, sanitized));
      writeEntry(entry.name, converted.targetName, converted.content);
    } catch (e) {
      result.errors.push({ name: originalName || '(unknown)', error: (e as Error).message });
    }
  }

  if (organize && createdPaths.length > 0) {
    try {
      const { readmeUpdated } = organizeAfterImport(mindRoot, createdPaths, targetSpaceNorm);
      if (readmeUpdated && targetSpaceNorm) {
        result.updatedFiles.push(path.posix.join(targetSpaceNorm, 'README.md'));
      }
    } catch {
      /* organize is best-effort */
    }
  }

  if (result.created.length > 0 || result.updatedFiles.length > 0) {
    services.knowledgeWrites?.onChanged?.({ treeChanged: true, paths: [...createdPaths, ...result.updatedFiles] });
  }

  return json(result);
}
