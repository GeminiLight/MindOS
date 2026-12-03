import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { resolveExistingSafe } from '../foundation/security/index.js';
import { LearningError } from './learning/model.js';

/** Real path of `target` even before it exists: its nearest existing ancestor, resolved, plus the rest. */
function realpathOfPossiblyMissing(target: string): string {
  let existing = path.resolve(target);
  const missing: string[] = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    missing.unshift(path.basename(existing));
    existing = parent;
  }
  return path.join(fs.realpathSync(existing), ...missing);
}

/**
 * This knowledge base's private record directory. Only writers create it;
 * readers get null when it does not exist yet, so reading never leaves an
 * empty directory behind for every knowledge base it looks at.
 */
function directory(root: string, create: true): string;
function directory(root: string, create: false): string | null;
function directory(root: string, create: boolean): string | null {
  const canonical = fs.realpathSync(root);
  const base = path.join(os.homedir(), '.mindos', 'private-learning');
  if (create) fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const physical = realpathOfPossiblyMissing(base);
  const relative = path.relative(canonical, physical);
  if (
    !relative ||
    (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  )
    throw new LearningError(
      'storage',
      'Private learning storage must be outside the knowledge root.',
    );
  const leaf = createHash('sha256').update(canonical).digest('hex').slice(0, 24);
  if (!create) {
    const dir = path.join(physical, leaf);
    return fs.existsSync(dir) ? resolveExistingSafe(physical, leaf) : null;
  }
  const dir = resolveExistingSafe(physical, leaf);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
function file(root: string, name: string, create: boolean): string | null {
  if (!/^(transfer|methodcheck|study|cohort|inquiry|comparison|coevolution)-[a-f0-9]{24}\.json$/.test(name))
    throw new LearningError('invalid', 'Invalid private record id.');
  const dir = create ? directory(root, true) : directory(root, false);
  return dir ? resolveExistingSafe(dir, name) : null;
}
export function privateRecordNames(root: string): string[] {
  const dir = directory(root, false);
  return dir ? fs.readdirSync(dir) : [];
}
export function readPrivateRecord(
  root: string,
  name: string,
  maxBytes: number,
): unknown | null {
  try {
    const target = file(root, name, false);
    if (!target) return null;
    if (fs.statSync(target).size > maxBytes)
      throw new Error('Private record exceeds size bound');
    const value: unknown = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (value === null) throw new Error('Private record is null');
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if (error instanceof LearningError) throw error;
    throw new LearningError(
      'storage',
      'Could not read this private record. Existing data was preserved.',
    );
  }
}
export function writePrivateRecord(
  root: string,
  name: string,
  value: unknown,
  maxBytes = Infinity,
) {
  const serialized = JSON.stringify(value, null, 2);
  // Match the reader's byte budget before publishing, including multibyte text.
  if (Buffer.byteLength(serialized) > maxBytes)
    throw new LearningError(
      'storage',
      'This record has reached its storage limit. Existing data was preserved.',
    );
  const target = file(root, name, true)!;
  const temp = target + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, serialized, {
      mode: 0o600,
      flag: 'wx',
    });
    fs.renameSync(temp, target);
  } catch {
    throw new LearningError(
      'storage',
      'Could not save this private record. Please retry.',
    );
  } finally {
    try {
      fs.unlinkSync(temp);
    } catch {
      /* Successful rename removed the temporary file. */
    }
  }
}
export function withPrivateRecordLock<T>(root: string, action: () => T): T {
  const lock = resolveExistingSafe(directory(root, true), '.lock');
  let acquired = false;
  try {
    if (fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs > 30_000)
      fs.unlinkSync(lock);
    try {
      fs.writeFileSync(lock, '', { mode: 0o600, flag: 'wx' });
      acquired = true;
    } catch {
      throw new LearningError(
        'conflict',
        'A private record is being saved. Please retry.',
      );
    }
    return action();
  } finally {
    if (acquired) fs.unlinkSync(lock);
  }
}
