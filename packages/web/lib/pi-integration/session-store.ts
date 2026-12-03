import os from 'os';
import {
  deleteMindosPiSessionDir,
  mindosPiSessionExists,
  resolveMindosPiSessionDir,
} from '@geminilight/mindos/agent/mindos-pi';

/**
 * The built-in agent's per-chat Pi transcripts. The layout is the shared core
 * one (`~/.mindos/sessions/<chat id>`), so the Product Server continues the
 * same chats; these wrappers bind it to the Web process's home directory.
 */

export function getSessionDir(sessionId: string): string {
  return resolveMindosPiSessionDir(os.homedir(), sessionId);
}

export function sessionDirExists(sessionId: string): boolean {
  return mindosPiSessionExists(os.homedir(), sessionId);
}

export function deleteSessionDir(sessionId: string): boolean {
  return deleteMindosPiSessionDir(os.homedir(), sessionId);
}
