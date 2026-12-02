import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type {
  ExternalRuntimeSessionListOptions,
  ExternalRuntimeSessionRecord,
  MaybeRecord,
  RuntimeSessionTranscriptAdapter,
} from '../types.js';
import {
  parseOpenCodeTextRows,
  safeLimit,
  sortAndLimit,
  toExternalRecord,
  type OpenCodeTextRow,
} from '../normalizer.js';

type OpenCodeSessionRow = {
  id: string;
  directory: string;
  title: string;
  time_created: number;
  time_updated: number;
};

type OpenCodeDbListOptions = {
  cwd?: string;
  sessionId?: string;
  limit?: number;
  updatedSince?: number;
  maxSessionsPerProject?: number;
};

type OpenCodeSessionTextRow = OpenCodeTextRow & { session_id: string };

interface OpenCodeDbReader {
  listSessions(options: OpenCodeDbListOptions): Promise<OpenCodeSessionRow[]>;
  /** Text parts for many sessions in one query, grouped by session. */
  listTextRows(sessionIds: string[]): Promise<Map<string, OpenCodeTextRow[]>>;
}

const execFileAsync = promisify(execFile);
/**
 * Generous because results are now only session rows and `text` parts. The old
 * 10MB cap sat under one session's tool output, and the error was swallowed —
 * the session stayed in the list with its conversation silently empty.
 */
const SQLITE_MAX_BUFFER = 256 * 1024 * 1024;

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlInteger(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : undefined;
}

async function runSqliteJson<T extends MaybeRecord>(
  dbPath: string,
  sql: string,
): Promise<T[]> {
  if (!existsSync(dbPath)) return [];
  try {
    const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', dbPath, sql], {
      maxBuffer: SQLITE_MAX_BUFFER,
    });
    const parsed = JSON.parse(stdout || '[]');
    return Array.isArray(parsed) ? parsed.filter((item): item is T => !!item && typeof item === 'object' && !Array.isArray(item)) : [];
  } catch {
    return [];
  }
}

function createOpenCodeSqliteCliReader(dbPath: string): OpenCodeDbReader {
  return {
    listSessions(options) {
      const where: string[] = [];
      if (options.cwd?.trim()) where.push(`directory = ${sqlString(resolve(options.cwd.trim()))}`);
      if (options.sessionId?.trim()) where.push(`id = ${sqlString(options.sessionId.trim())}`);
      const since = sqlInteger(options.updatedSince);
      if (since !== undefined) where.push(`time_updated >= ${since}`);
      const filter = where.length ? ` where ${where.join(' and ')}` : '';
      const cap = sqlInteger(options.maxSessionsPerProject);
      const limit = safeLimit(options.limit);
      // Per directory, so one batch job writing many sessions into one project
      // cannot use up the budget for every project a person works in.
      const sql = cap !== undefined && cap > 0
        ? `select id, directory, title, time_created, time_updated from (select *, row_number() over (partition by directory order by time_updated desc) as rank from session${filter}) where rank <= ${cap} order by time_updated desc limit ${limit};`
        : `select id, directory, title, time_created, time_updated from session${filter} order by time_updated desc limit ${limit};`;
      return runSqliteJson<OpenCodeSessionRow>(dbPath, sql);
    },
    async listTextRows(sessionIds) {
      const grouped = new Map<string, OpenCodeTextRow[]>();
      if (sessionIds.length === 0) return grouped;
      // One process for every session, and only `text` parts: the parser keeps
      // nothing else, and tool output and attached files were most of the bytes.
      const rows = await runSqliteJson<OpenCodeSessionTextRow>(
        dbPath,
        `select p.session_id as session_id, m.id as message_id, m.time_created as message_time_created, m.data as message_data, p.time_created as part_time_created, p.data as part_data from part p join message m on m.id = p.message_id where p.session_id in (${sessionIds.map(sqlString).join(', ')}) and json_extract(p.data, '$.type') = 'text' order by m.time_created, p.time_created;`,
      );
      for (const row of rows) {
        const list = grouped.get(row.session_id) ?? [];
        list.push(row);
        grouped.set(row.session_id, list);
      }
      return grouped;
    },
  };
}

function createOpenCodeDbReaders(dbPath: string): OpenCodeDbReader[] {
  return [
    createOpenCodeSqliteCliReader(dbPath),
  ];
}

export async function listOpenCodeSessions(
  options: ExternalRuntimeSessionListOptions,
): Promise<ExternalRuntimeSessionRecord[]> {
  const home = options.homeDir ?? homedir();
  const dbPath = join(home, '.local', 'share', 'opencode', 'opencode.db');
  const [reader] = createOpenCodeDbReaders(dbPath);
  if (!reader) return [];
  const rows = (await reader.listSessions(options)).filter((row) => typeof row.id === 'string');
  const textBySession = await reader.listTextRows(rows.map((row) => row.id));

  const records: ExternalRuntimeSessionRecord[] = [];
  for (const row of rows) {
    const messages = parseOpenCodeTextRows(textBySession.get(row.id) ?? []);
    records.push(toExternalRecord({
      id: row.id,
      title: typeof row.title === 'string' ? row.title : row.id,
      cwd: typeof row.directory === 'string' ? row.directory : options.cwd,
      createdAt: row.time_created,
      updatedAt: row.time_updated,
      messages,
      transcriptSource: 'opencode',
    }));
  }
  return sortAndLimit(records, options.limit);
}

export const OPENCODE_SESSION_TRANSCRIPT_ADAPTER: RuntimeSessionTranscriptAdapter = {
  id: 'opencode',
  aliases: ['opencode', 'open-code', 'opencode-cli'],
  transcriptSource: 'opencode',
  status: 'supported',
  durable: true,
  summary: 'Reads OpenCode native sessions from ~/.local/share/opencode/opencode.db.',
  listSessions: listOpenCodeSessions,
};
