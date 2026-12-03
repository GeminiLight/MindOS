import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

/**
 * Where the built-in agent keeps a chat's Pi transcript, so the next turn of
 * the same chat continues it: `~/.mindos/sessions/<chat id>`. One layout for
 * every host, so a chat started on the Web host continues on the Product
 * Server and back. The home directory is always passed in (tests and hosts
 * inject it), never read from the process.
 */

function sessionsRoot(homeDir: string): string {
  return path.join(homeDir, '.mindos', 'sessions');
}

export function mindosPiSessionDir(homeDir: string, chatSessionId: string): string {
  // Ids become one path segment; `.` is replaced too, so `..` cannot climb out.
  const safe = chatSessionId.replace(/[^a-zA-Z0-9_-]/g, '_') || '_';
  return path.join(sessionsRoot(homeDir), safe);
}

/** The Product Server used to key transcripts by a hash under `pi-sessions/`. */
function legacyProductServerDir(homeDir: string, chatSessionId: string): string {
  return path.join(homeDir, '.mindos', 'pi-sessions', createHash('sha256').update(chatSessionId).digest('hex'));
}

/**
 * The session folder for a turn, moving a transcript left in the Product
 * Server's old location into place first (never over an existing one).
 */
export function resolveMindosPiSessionDir(homeDir: string, chatSessionId: string): string {
  const dir = mindosPiSessionDir(homeDir, chatSessionId);
  if (!existsSync(dir)) {
    const legacy = legacyProductServerDir(homeDir, chatSessionId);
    if (existsSync(legacy)) {
      try {
        mkdirSync(path.dirname(dir), { recursive: true });
        renameSync(legacy, dir);
      } catch {
        // A failed move only means this chat starts a fresh transcript.
      }
    }
  }
  return dir;
}

export function mindosPiSessionExists(homeDir: string, chatSessionId: string): boolean {
  const dir = mindosPiSessionDir(homeDir, chatSessionId);
  try {
    return readdirSync(dir).some((file) => file.endsWith('.jsonl'));
  } catch {
    return false;
  }
}

export function deleteMindosPiSessionDir(homeDir: string, chatSessionId: string): boolean {
  const dir = mindosPiSessionDir(homeDir, chatSessionId);
  if (!existsSync(dir)) return false;
  try {
    rmSync(dir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}
