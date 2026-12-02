'use server';

import fs from 'fs';
import path from 'path';
import { createFile, deleteFile, deleteDirectory, convertToSpace, renameFile, renameSpace, getMindRoot, invalidateCache, collectAllFiles } from '@/lib/fs';
import { moveToTrash, restoreFromTrash, restoreAsCopy, permanentlyDelete, listTrash, emptyTrash, purgeExpired, type TrashMeta } from '@geminilight/mindos/server';
import { resolveExistingSafe } from '@/lib/core/security';
import { createSpaceFilesystem, generateReadmeTemplate } from '@/lib/core/create-space';
import { INSTRUCTION_TEMPLATE, cleanDirName } from '@/lib/core/space-scaffold';
import { revalidatePath } from 'next/cache';
import { UNDELETABLE_FILES } from '@/lib/types';

export async function createFileAction(dirPath: string, fileName: string): Promise<{ success: boolean; filePath?: string; error?: string }> {
  try {
    const name = fileName.trim();
    if (!name) return { success: false, error: 'File name is required' };
    if (name.includes('/') || name.includes('\\')) {
      return { success: false, error: 'File name must not contain path separators' };
    }
    // Ensure extension
    const hasExt = name.endsWith('.md') || name.endsWith('.csv');
    const finalName = hasExt ? name : `${name}.md`;
    const filePath = dirPath ? `${dirPath}/${finalName}` : finalName;
    createFile(filePath);
    revalidatePath('/', 'layout');
    return { success: true, filePath };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to create file' };
  }
}

export async function deleteFileAction(filePath: string): Promise<{ success: boolean; trashId?: string; error?: string }> {
  try {
    const basename = path.posix.basename(filePath);
    if (!filePath.includes('/') && UNDELETABLE_FILES.has(basename)) {
      return { success: false, error: `"${basename}" is protected and cannot be deleted` };
    }
    const meta = moveToTrash(getMindRoot(), filePath);
    invalidateCache();
    revalidatePath('/', 'layout');
    return { success: true, trashId: meta.id };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to delete file' };
  }
}

export async function renameFileAction(oldPath: string, newName: string): Promise<{ success: boolean; newPath?: string; error?: string }> {
  try {
    const newPath = renameFile(oldPath, newName);
    revalidatePath('/', 'layout');
    return { success: true, newPath };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to rename file' };
  }
}

export async function convertToSpaceAction(
  dirPath: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    convertToSpace(dirPath);
    revalidatePath('/', 'layout');
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to convert to space' };
  }
}

export async function deleteFolderAction(
  dirPath: string,
): Promise<{ success: boolean; trashId?: string; error?: string }> {
  try {
    const meta = moveToTrash(getMindRoot(), dirPath);
    invalidateCache();
    revalidatePath('/', 'layout');
    return { success: true, trashId: meta.id };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to delete folder' };
  }
}

export async function renameSpaceAction(
  spacePath: string,
  newName: string,
): Promise<{ success: boolean; newPath?: string; error?: string }> {
  try {
    const newPath = renameSpace(spacePath, newName);
    revalidatePath('/', 'layout');
    return { success: true, newPath };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to rename space' };
  }
}

export async function deleteSpaceAction(
  spacePath: string,
): Promise<{ success: boolean; trashId?: string; error?: string }> {
  try {
    const meta = moveToTrash(getMindRoot(), spacePath);
    invalidateCache();
    revalidatePath('/', 'layout');
    return { success: true, trashId: meta.id };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to delete space' };
  }
}

export async function undoDeleteAction(trashId: string): Promise<{ success: boolean; error?: string }> {
  try {
    restoreFromTrash(getMindRoot(), trashId, false);
    invalidateCache();
    revalidatePath('/', 'layout');
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Undo failed' };
  }
}

/**
 * Create a new Mind Space with README.md and INSTRUCTION.md.
 * The description is written into README.md so it appears on the homepage Space card
 * and is loaded by Agent bootstrap as directory context.
 */
export async function createSpaceAction(
  name: string,
  description: string,
  parentPath: string = ''
): Promise<{ success: boolean; path?: string; error?: string }> {
  try {
    const { path: fullPath } = createSpaceFilesystem(getMindRoot(), name, description, parentPath);
    invalidateCache();
    revalidatePath('/', 'layout');
    return { success: true, path: fullPath };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create space';
    if (msg.includes('already exists')) {
      return { success: false, error: 'A space with this name already exists' };
    }
    return { success: false, error: msg };
  }
}

/**
 * Revert AI-generated space content back to scaffold templates.
 * Called when user discards AI initialization from SpaceInitToast.
 */
export async function revertSpaceInitAction(
  spacePath: string,
  name: string,
  description: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const mindRoot = getMindRoot();
    const absDir = resolveExistingSafe(mindRoot, spacePath);

    const readmePath = path.join(absDir, 'README.md');
    const instructionPath = path.join(absDir, 'INSTRUCTION.md');

    const readmeContent = generateReadmeTemplate(spacePath, name, description);
    fs.writeFileSync(readmePath, readmeContent, 'utf-8');

    const dirName = cleanDirName(name);
    fs.writeFileSync(instructionPath, INSTRUCTION_TEMPLATE(dirName), 'utf-8');

    invalidateCache();
    revalidatePath('/', 'layout');
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to revert' };
  }
}

const EXAMPLE_PREFIX = '🧪_example_';

export async function scanExampleFilesAction(): Promise<{ files: string[] }> {
  const all = collectAllFiles();
  const examples = all.filter(f => path.basename(f).startsWith(EXAMPLE_PREFIX));
  return { files: examples };
}

export async function cleanupExamplesAction(): Promise<{ success: boolean; deleted: number; error?: string }> {
  try {
    const { files } = await scanExampleFilesAction();
    if (files.length === 0) return { success: true, deleted: 0 };

    const root = getMindRoot();
    for (const relPath of files) {
      const absPath = path.resolve(root, relPath);
      if (absPath.startsWith(root) && fs.existsSync(absPath)) {
        fs.unlinkSync(absPath);
      }
    }

    // Clean up empty directories left behind
    const dirs = new Set(files.map(f => path.dirname(path.resolve(root, f))));
    const sortedDirs = [...dirs].sort((a, b) => b.length - a.length);
    for (const dir of sortedDirs) {
      try {
        if (dir.startsWith(root) && dir !== root) {
          const entries = fs.readdirSync(dir);
          if (entries.length === 0) fs.rmdirSync(dir);
        }
      } catch { /* directory not empty or already removed */ }
    }

    invalidateCache();
    revalidatePath('/', 'layout');
    return { success: true, deleted: files.length };
  } catch (err) {
    return { success: false, deleted: 0, error: err instanceof Error ? err.message : 'Failed to cleanup' };
  }
}

// ─── Directory Listing ────────────────────────────────────────────────────────

export async function listDirFilesAction(dirPath: string): Promise<string[]> {
  const allFiles = collectAllFiles();
  const prefix = dirPath.endsWith('/') ? dirPath : dirPath + '/';
  return allFiles.filter(f => f.startsWith(prefix));
}

// ─── Trash Actions ────────────────────────────────────────────────────────────

export async function listTrashAction(): Promise<TrashMeta[]> {
  // Purge expired items on each list call (lazy cleanup)
  purgeExpired(getMindRoot());
  return listTrash(getMindRoot());
}

export async function restoreFromTrashAction(
  trashId: string,
  mode: 'restore' | 'overwrite' | 'copy' = 'restore',
): Promise<{ success: boolean; restoredPath?: string; error?: string; conflict?: boolean }> {
  try {
    const root = getMindRoot();
    let result: { restoredPath: string };
    if (mode === 'copy') {
      result = restoreAsCopy(root, trashId);
    } else {
      result = restoreFromTrash(root, trashId, mode === 'overwrite');
    }
    invalidateCache();
    revalidatePath('/', 'layout');
    return { success: true, restoredPath: result.restoredPath };
  } catch (err: unknown) {
    const e = err as Error & { code?: string };
    if (e.code === 'RESTORE_CONFLICT') {
      return { success: false, error: e.message, conflict: true };
    }
    return { success: false, error: e.message ?? 'Failed to restore' };
  }
}

export async function permanentlyDeleteAction(trashId: string): Promise<{ success: boolean; error?: string }> {
  try {
    permanentlyDelete(getMindRoot(), trashId);
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to delete' };
  }
}

export async function emptyTrashAction(): Promise<{ success: boolean; count?: number; error?: string }> {
  try {
    const count = emptyTrash(getMindRoot());
    return { success: true, count };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to empty trash' };
  }
}
