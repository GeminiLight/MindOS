import { posix } from 'node:path';

/**
 * Files no destructive operation may touch, whoever asks: the HTTP file route
 * and the agent's file tools both check here, so an agent cannot trash or
 * move what the UI refuses to.
 */

export const MINDOS_BUILTIN_ASSISTANT_IDS: ReadonlySet<string> = new Set([
  'inbox-organizer',
  'dreaming',
  'echo-imprint',
  'echo-threader',
  'echo-insight',
  'echo-promotion',
]);

/** Normalize a knowledge-relative path: forward slashes, no `./`, no leading or trailing slash. */
function normalizeKnowledgePath(filePath: string): string {
  const normalized = posix.normalize(filePath.split('\\').join('/'));
  return normalized.replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
}

export function isBuiltinAssistantPath(filePath: string): boolean {
  const parts = normalizeKnowledgePath(filePath).split('/');
  if (parts[0] !== '.mindos' || parts[1] !== 'assistants' || typeof parts[2] !== 'string') return false;
  const id = parts.length === 3 && parts[2].endsWith('.md') ? parts[2].slice(0, -3) : parts[2];
  return MINDOS_BUILTIN_ASSISTANT_IDS.has(id);
}

export type DestructiveFileOperation = 'deleted' | 'renamed' | 'renamed into' | 'moved' | 'moved into';

/** Throws when `operation` on `filePath` would destroy a protected file. */
export function assertDestructiveFileOperationAllowed(filePath: string, operation: DestructiveFileOperation): void {
  if (operation === 'deleted' && normalizeKnowledgePath(filePath) === 'TODO.md') {
    throw new ProtectedFileError(`"${filePath}" is a protected file and cannot be deleted`);
  }
  if (isBuiltinAssistantPath(filePath)) {
    throw new ProtectedFileError(`Access denied: built-in Assistant "${filePath}" cannot be ${operation}`);
  }
}

export class ProtectedFileError extends Error {
  readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'ProtectedFileError';
  }
}
