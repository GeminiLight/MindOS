import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  moveToTrash,
  permanentlyDelete,
  restoreAsCopy,
  restoreFromTrash,
  type TrashMeta,
  listTrash,
  emptyTrash,
  purgeExpired,
} from './trash.js';

function mkTempMindRoot(): string {
  // A nested root, so the sibling .trash directories land inside the temp dir.
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'mindos-trash-'));
  const root = path.join(parent, 'mind');
  fs.mkdirSync(root);
  return root;
}

function cleanupMindRoot(mindRoot: string): void {
  fs.rmSync(path.dirname(mindRoot), { recursive: true, force: true });
}

function seedFile(mindRoot: string, relativePath: string, content: string): void {
  const abs = path.join(mindRoot, relativePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function metaPath(mindRoot: string, id: string): string {
  return path.join(path.dirname(mindRoot), '.trash-meta', `${id}.json`);
}

describe('trash', () => {
  let mindRoot: string;

  beforeEach(() => {
    mindRoot = mkTempMindRoot();
  });

  afterEach(() => {
    cleanupMindRoot(mindRoot);
    fs.rmSync(path.join(path.dirname(mindRoot), '.trash'), { recursive: true, force: true });
    fs.rmSync(path.join(path.dirname(mindRoot), '.trash-meta'), { recursive: true, force: true });
  });

  it('moves files to sibling trash with recoverable metadata', () => {
    seedFile(mindRoot, 'note.md', 'hello');

    const meta = moveToTrash(mindRoot, 'note.md');

    expect(fs.existsSync(path.join(mindRoot, 'note.md'))).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(mindRoot), '.trash', meta.id))).toBe(true);
    expect(JSON.parse(fs.readFileSync(metaPath(mindRoot, meta.id), 'utf-8'))).toMatchObject({
      originalPath: 'note.md',
      fileName: 'note.md',
    });
  });

  it('does not move files through symlinks that resolve outside mindRoot', () => {
    const outsideRoot = fs.mkdtempSync(path.join(path.dirname(mindRoot), 'mindos-trash-outside-'));
    try {
      fs.writeFileSync(path.join(outsideRoot, 'secret.md'), 'outside', 'utf-8');
      fs.symlinkSync(outsideRoot, path.join(mindRoot, 'linked-outside'), 'dir');

      expect(() => moveToTrash(mindRoot, 'linked-outside/secret.md')).toThrow('Access denied');
      expect(fs.readFileSync(path.join(outsideRoot, 'secret.md'), 'utf-8')).toBe('outside');
    } finally {
      fs.rmSync(outsideRoot, { recursive: true, force: true });
    }
  });

  it('does not move files into a symlinked trash directory outside the root parent', () => {
    const outsideRoot = fs.mkdtempSync(path.join(path.dirname(mindRoot), 'mindos-trash-target-outside-'));
    const trashPath = path.join(path.dirname(mindRoot), '.trash');
    try {
      seedFile(mindRoot, 'note.md', 'hello');
      fs.symlinkSync(outsideRoot, trashPath, 'dir');

      expect(() => moveToTrash(mindRoot, 'note.md')).toThrow('Access denied');
      expect(fs.existsSync(path.join(mindRoot, 'note.md'))).toBe(true);
      expect(fs.readdirSync(outsideRoot)).toEqual([]);
    } finally {
      try { fs.rmSync(trashPath, { recursive: true, force: true }); } catch {}
      fs.rmSync(outsideRoot, { recursive: true, force: true });
    }
  });

  it('does not restore trash items through symlinked original parents outside mindRoot', () => {
    seedFile(mindRoot, 'safe.md', 'hello');
    const meta = moveToTrash(mindRoot, 'safe.md');
    const outsideRoot = fs.mkdtempSync(path.join(path.dirname(mindRoot), 'mindos-trash-restore-outside-'));
    try {
      fs.symlinkSync(outsideRoot, path.join(mindRoot, 'linked-outside'), 'dir');
      const edited: TrashMeta = {
        ...meta,
        originalPath: 'linked-outside/restored.md',
      };
      fs.writeFileSync(metaPath(mindRoot, meta.id), JSON.stringify(edited, null, 2), 'utf-8');

      expect(() => restoreFromTrash(mindRoot, meta.id, true)).toThrow('Access denied');
      expect(fs.existsSync(path.join(outsideRoot, 'restored.md'))).toBe(false);
      expect(fs.existsSync(path.join(path.dirname(mindRoot), '.trash', meta.id))).toBe(true);
    } finally {
      fs.rmSync(outsideRoot, { recursive: true, force: true });
    }
  });

  it('restores copies with POSIX relative paths in nested directories', () => {
    seedFile(mindRoot, 'Folder/note.md', 'hello');
    const meta = moveToTrash(mindRoot, 'Folder/note.md');
    seedFile(mindRoot, 'Folder/note (copy).md', 'existing');

    const result = restoreAsCopy(mindRoot, meta.id);

    expect(result.restoredPath).toBe('Folder/note (copy 2).md');
    expect(fs.existsSync(path.join(mindRoot, 'Folder', 'note (copy 2).md'))).toBe(true);
  });

  it('rejects trash ids with path separators', () => {
    expect(() => permanentlyDelete(mindRoot, '../outside')).toThrow('Invalid trash id');
    expect(() => restoreFromTrash(mindRoot, 'nested/id')).toThrow('Invalid trash id');
  });

  it('lists newest first, empties, and purges only expired items', () => {
    seedFile(mindRoot, 'a.md', 'a');
    seedFile(mindRoot, 'b.md', 'b');
    const first = moveToTrash(mindRoot, 'a.md');
    const second = moveToTrash(mindRoot, 'b.md');
    fs.writeFileSync(metaPath(mindRoot, first.id), JSON.stringify({ ...first, deletedAt: '2020-01-01T00:00:00.000Z', expiresAt: '2020-01-31T00:00:00.000Z' }));

    expect(listTrash(mindRoot).map((item) => item.id)).toEqual([second.id, first.id]);
    expect(purgeExpired(mindRoot)).toBe(1);
    expect(listTrash(mindRoot).map((item) => item.id)).toEqual([second.id]);
    expect(emptyTrash(mindRoot)).toBe(1);
    expect(listTrash(mindRoot)).toEqual([]);
  });

  it('moves a directory as a whole', () => {
    seedFile(mindRoot, 'Space/one.md', '1');
    const meta = moveToTrash(mindRoot, 'Space');
    expect(meta.isDirectory).toBe(true);
    expect(fs.existsSync(path.join(mindRoot, 'Space'))).toBe(false);
    restoreFromTrash(mindRoot, meta.id);
    expect(fs.readFileSync(path.join(mindRoot, 'Space/one.md'), 'utf-8')).toBe('1');
  });
});
