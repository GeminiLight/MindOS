import fs from 'node:fs';
import path from 'node:path';
import { resolveExistingSafe } from '../foundation/security/index.js';
import { createError } from '../foundation/errors/index.js';

/**
 * The knowledge-base trash: deleted files move to `<parent>/.trash/<id>` with
 * metadata in `<parent>/.trash-meta/<id>.json`, next to (never inside) the
 * mind root, and expire after 30 days. Every delete goes through here, so
 * whatever deleted a file (UI, agent, automation) the Trash page can restore it.
 */

// ─── Types ───────────────────────────────────────────────────────────────────

export interface TrashMeta {
  id: string;
  originalPath: string;
  deletedAt: string;
  expiresAt: string;
  fileName: string;
  isDirectory: boolean;
}

const TRASH_DIR = '.trash';
const META_DIR = '.trash-meta';
const EXPIRY_DAYS = 30;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function siblingDir(mindRoot: string, name: string): string {
  return resolveSafeSiblingDir(mindRoot, name);
}

function trashRoot(mindRoot: string): string {
  return siblingDir(mindRoot, TRASH_DIR);
}

function metaRoot(mindRoot: string): string {
  return siblingDir(mindRoot, META_DIR);
}

function ensureDirs(mindRoot: string): void {
  fs.mkdirSync(trashRoot(mindRoot), { recursive: true });
  fs.mkdirSync(metaRoot(mindRoot), { recursive: true });
}

function resolveSafeSiblingDir(mindRoot: string, name: string): string {
  assertTrashId(name);
  const parent = path.resolve(path.dirname(mindRoot));
  const target = path.resolve(parent, name);
  const relativeToParent = path.relative(parent, target);
  if (relativeToParent === '..' || relativeToParent.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToParent)) {
    throw createError('FORBIDDEN', 'Access denied: trash directory outside root parent');
  }

  if (fs.existsSync(target)) {
    if (fs.lstatSync(target).isSymbolicLink()) {
      throw createError('FORBIDDEN', 'Access denied: trash directory must not be a symlink');
    }
    const parentReal = fs.realpathSync(parent);
    const targetReal = fs.realpathSync(target);
    const realRelative = path.relative(parentReal, targetReal);
    if (realRelative === '..' || realRelative.startsWith(`..${path.sep}`) || path.isAbsolute(realRelative)) {
      throw createError('FORBIDDEN', 'Access denied: trash directory outside root parent');
    }
  }

  return target;
}

function assertTrashId(id: string): void {
  if (!id || id.includes('/') || id.includes('\\') || path.basename(id) !== id) {
    throw new Error('Invalid trash id');
  }
}

/** Sanitize filename for use as trash ID — strip all unsafe characters */
function generateId(fileName: string): string {
  const safe = fileName.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, '_');
  return `${Date.now()}_${safe}`;
}

function writeMeta(mindRoot: string, meta: TrashMeta): void {
  assertTrashId(meta.id);
  const metaPath = path.join(metaRoot(mindRoot), `${meta.id}.json`);
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
}

function readMeta(mindRoot: string, id: string): TrashMeta | null {
  assertTrashId(id);
  const metaPath = path.join(metaRoot(mindRoot), `${id}.json`);
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
  } catch {
    return null;
  }
}

function deleteMeta(mindRoot: string, id: string): void {
  assertTrashId(id);
  const metaPath = path.join(metaRoot(mindRoot), `${id}.json`);
  try { fs.unlinkSync(metaPath); } catch { /* already gone */ }
}

/**
 * Rename when possible (atomic, keeps large directories cheap); copy then
 * delete only across filesystems (EXDEV).
 */
function safeMove(src: string, dest: string, isDir: boolean): void {
  try {
    fs.renameSync(src, dest);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    if (isDir) {
      fs.cpSync(src, dest, { recursive: true });
      fs.rmSync(src, { recursive: true, force: true });
    } else {
      fs.copyFileSync(src, dest);
      fs.unlinkSync(src);
    }
  }
}

// ─── Core Operations ─────────────────────────────────────────────────────────

export function moveToTrash(mindRoot: string, filePath: string): TrashMeta {
  ensureDirs(mindRoot);
  const src = resolveExistingSafe(mindRoot, filePath);
  if (!fs.existsSync(src)) throw new Error(`File not found: ${filePath}`);

  const isDir = fs.statSync(src).isDirectory();
  const fileName = path.basename(filePath);
  const id = generateId(fileName);
  const dest = path.join(trashRoot(mindRoot), id);

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  safeMove(src, dest, isDir);

  const now = new Date();
  const meta: TrashMeta = {
    id,
    originalPath: filePath,
    deletedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + EXPIRY_DAYS * 86400000).toISOString(),
    fileName,
    isDirectory: isDir,
  };
  writeMeta(mindRoot, meta);
  return meta;
}

export function restoreFromTrash(mindRoot: string, trashId: string, overwrite = false): { restoredPath: string } {
  assertTrashId(trashId);
  const meta = readMeta(mindRoot, trashId);
  if (!meta) throw new Error('Item not found in trash');

  const trashPath = path.join(trashRoot(mindRoot), trashId);
  if (!fs.existsSync(trashPath)) throw new Error('Trash file missing from disk');

  const dest = resolveExistingSafe(mindRoot, meta.originalPath);

  // Check for conflicts
  if (fs.existsSync(dest) && !overwrite) {
    throw Object.assign(new Error('Restore conflict: file exists at original location'), { code: 'RESTORE_CONFLICT' });
  }

  // Ensure parent directory exists
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  if (meta.isDirectory) {
    if (overwrite && fs.existsSync(dest)) {
      fs.rmSync(dest, { recursive: true, force: true });
    }
  } else {
    if (overwrite && fs.existsSync(dest)) {
      fs.unlinkSync(dest);
    }
  }

  safeMove(trashPath, dest, meta.isDirectory);
  deleteMeta(mindRoot, trashId);
  return { restoredPath: meta.originalPath };
}

export function restoreAsCopy(mindRoot: string, trashId: string): { restoredPath: string } {
  assertTrashId(trashId);
  const meta = readMeta(mindRoot, trashId);
  if (!meta) throw new Error('Item not found in trash');

  const trashPath = path.join(trashRoot(mindRoot), trashId);
  if (!fs.existsSync(trashPath)) throw new Error('Trash file missing from disk');

  // Generate a unique copy name
  const originalPath = meta.originalPath.replace(/\\/g, '/');
  const dir = path.posix.dirname(originalPath);
  const ext = path.extname(meta.fileName);
  const base = path.basename(meta.fileName, ext);
  const joinRel = (fileName: string) => dir && dir !== '.' ? path.posix.join(dir, fileName) : fileName;
  let copyPath = joinRel(`${base} (copy)${ext}`);
  let counter = 2;
  while (fs.existsSync(resolveExistingSafe(mindRoot, copyPath))) {
    copyPath = joinRel(`${base} (copy ${counter})${ext}`);
    counter++;
  }

  const dest = resolveExistingSafe(mindRoot, copyPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  safeMove(trashPath, dest, meta.isDirectory);

  deleteMeta(mindRoot, trashId);
  return { restoredPath: copyPath };
}

export function permanentlyDelete(mindRoot: string, trashId: string): void {
  assertTrashId(trashId);
  const trashPath = path.join(trashRoot(mindRoot), trashId);
  try {
    if (fs.existsSync(trashPath)) {
      const stat = fs.statSync(trashPath);
      if (stat.isDirectory()) {
        fs.rmSync(trashPath, { recursive: true, force: true });
      } else {
        fs.unlinkSync(trashPath);
      }
    }
  } catch { /* file already gone */ }
  deleteMeta(mindRoot, trashId);
}

export function listTrash(mindRoot: string): TrashMeta[] {
  ensureDirs(mindRoot);
  const metaDir = metaRoot(mindRoot);
  let files: string[];
  try {
    files = fs.readdirSync(metaDir).filter(f => f.endsWith('.json'));
  } catch {
    return [];
  }
  const items: TrashMeta[] = [];

  for (const file of files) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(metaDir, file), 'utf-8')) as TrashMeta;
      assertTrashId(meta.id);
      // Verify the trash file still exists on disk
      const trashPath = path.join(trashRoot(mindRoot), meta.id);
      if (fs.existsSync(trashPath)) {
        items.push(meta);
      } else {
        // Clean up orphaned metadata
        try { fs.unlinkSync(path.join(metaDir, file)); } catch { /* race ok */ }
      }
    } catch {
      // Skip corrupt metadata files
    }
  }

  // Sort by deletion time, newest first
  items.sort((a, b) => new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime());
  return items;
}

export function emptyTrash(mindRoot: string): number {
  const items = listTrash(mindRoot);
  for (const item of items) {
    permanentlyDelete(mindRoot, item.id);
  }
  return items.length;
}

export function purgeExpired(mindRoot: string): number {
  const items = listTrash(mindRoot);
  const now = Date.now();
  let count = 0;
  for (const item of items) {
    if (new Date(item.expiresAt).getTime() <= now) {
      permanentlyDelete(mindRoot, item.id);
      count++;
    }
  }
  return count;
}
