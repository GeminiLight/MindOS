/**
 * Path utilities
 */

import os from 'node:os'
import { resolve } from 'node:path'

/**
 * Expand a leading `~`, `~/` or `~\` to the home directory. Shared by the
 * server handlers, the Web MCP adapters, the ACP detector and the CLI so the
 * "~ means home" rule lives in exactly one place. `os.homedir()` is read at
 * call time (default import) so tests can spy on it.
 */
export function expandHome(input: string, homeDir: string = os.homedir()): string {
  if (input === '~') return homeDir
  if (input.startsWith('~/') || input.startsWith('~\\')) return resolve(homeDir, input.slice(2))
  return input
}

/** Expand Windows-style `%VAR%` references; unknown names are left as-is. */
export function expandWindowsEnvVars(input: string, env: NodeJS.ProcessEnv = process.env): string {
  return input.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (match, name: string) => env[name] ?? match)
}
