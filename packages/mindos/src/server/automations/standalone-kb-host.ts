import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, posix, relative } from 'node:path';
import { homedir } from 'node:os';
import {
  resolveExistingSafe,
  resolveSafe,
} from '../../foundation/security/index.js';
import {
  collectAllFilesFromMindRoot,
  getRecentlyModifiedFromMindRoot,
  getSkillRootsFromRuntime,
  searchMindRoot,
  type MindosRuntimeSettings,
} from '../runtime.js';
import {
  appendSeparatorFor,
  insertAfterHeadingInText,
  replaceLinesInText,
  replaceSectionInText,
} from '../mind-root-edits.js';
import { moveToTrash } from '../trash.js';
import { findBacklinkEntries, getLinkSnapshot } from '../link-index.js';
import { createHybridSearch } from '../embedding/hybrid.js';
import { resolveEmbeddingConfig } from '../embedding/provider.js';
import {
  createMindosKbToolkit,
  type MindosKbFileTreeNode,
  type MindosKbToolsHost,
} from '../../agent/tool/kb-tools.js';

export function createStandaloneAutomationKbHost(input: {
  mindRoot: string;
  settings: MindosRuntimeSettings;
  runtimeRoot?: string;
  homeDir?: string;
}): MindosKbToolsHost {
  const { mindRoot } = input;
  // The same hybrid search the Product Server serves: semantic hits too when
  // embeddings are on (the persisted index makes a per-run instance cheap).
  const hybrid = createHybridSearch({
    mindRoot,
    bm25: (query, options) => searchMindRoot(mindRoot, query, options),
    listFiles: () => collectAllFilesFromMindRoot(mindRoot),
    readText: (filePath) => readFileSync(resolveExistingSafe(mindRoot, filePath), 'utf-8'),
    getConfig: () => resolveEmbeddingConfig(input.settings.embedding),
    persistPath: join(input.homeDir ?? homedir(), '.mindos', 'embedding-index.json'),
  });
  const normalize = (absolute: string) => relative(mindRoot, absolute).split('\\').join('/');
  return {
    files: {
      getMindRoot: () => mindRoot,
      getFileTree: () => buildFileTree(collectAllFilesFromMindRoot(mindRoot)),
      getFileContent: (filePath) => readFileSync(resolveExistingSafe(mindRoot, filePath), 'utf-8'),
      getRecentlyModified: (limit) => getRecentlyModifiedFromMindRoot(mindRoot, limit),
      saveFileContent: (filePath, content) => writeText(mindRoot, filePath, content),
      createFile: (filePath, content) => {
        const absolute = resolveExistingSafe(mindRoot, filePath);
        mkdirSync(dirname(absolute), { recursive: true });
        writeFileSync(absolute, content, { encoding: 'utf-8', flag: 'wx' });
      },
      appendToFile: (filePath, content) => {
        const absolute = resolveExistingSafe(mindRoot, filePath);
        mkdirSync(dirname(absolute), { recursive: true });
        appendFileSync(absolute, `${appendSeparator(absolute)}${content}`, 'utf-8');
      },
      insertAfterHeading: (filePath, heading, content) => {
        writeText(mindRoot, filePath, insertAfterHeadingInText(readText(mindRoot, filePath), heading, content));
      },
      updateSection: (filePath, heading, content) => {
        writeText(mindRoot, filePath, replaceSectionInText(readText(mindRoot, filePath), heading, content));
      },
      updateLines: (_root, filePath, startIndex, endIndex, lines) => {
        writeText(mindRoot, filePath, replaceLinesInText(readText(mindRoot, filePath), startIndex, endIndex, lines));
      },
      // The shared trash, so files an automation deletes show up on the Trash page.
      moveToTrashFile: (filePath) => moveToTrash(mindRoot, filePath),
      renameFile: (filePath, newName) => {
        assertLeafName(newName);
        const source = resolveExistingSafe(mindRoot, filePath);
        const targetRelative = posix.join(posix.dirname(filePath.split('\\').join('/')), newName);
        const target = resolveExistingSafe(mindRoot, targetRelative);
        if (existsSync(target)) throw new Error(`Destination already exists: ${targetRelative}`);
        renameSync(source, target);
        return normalize(target);
      },
      moveFile: (fromPath, toPath) => {
        const source = resolveExistingSafe(mindRoot, fromPath);
        const target = resolveExistingSafe(mindRoot, toPath);
        if (existsSync(target)) throw new Error(`Destination already exists: ${toPath}`);
        mkdirSync(dirname(target), { recursive: true });
        renameSync(source, target);
        return { newPath: normalize(target), affectedFiles: [] };
      },
      findBacklinks: (filePath) => findBacklinkEntries(getLinkSnapshot({ mindRoot }), filePath),
      gitLog: (filePath, limit) => gitLog(mindRoot, filePath, limit),
      gitShowFile: (filePath, commit) => execFileSync('git', ['show', `${commit}:${filePath}`], { cwd: mindRoot, encoding: 'utf-8' }),
      appendCsvRow: (filePath, row) => appendCsvRow(mindRoot, filePath, row),
    },
    hybridSearch: async (_root, query) => hybrid.search(query, { limit: 30 }),
    readSkillContent: (name) => readSkillContent(name, input),
  };
}

export function createStandaloneAutomationKbToolkit(input: {
  mindRoot: string;
  settings: MindosRuntimeSettings;
  runtimeRoot?: string;
  homeDir?: string;
}) {
  return createMindosKbToolkit(createStandaloneAutomationKbHost(input));
}

function buildFileTree(files: string[]): MindosKbFileTreeNode[] {
  const root: MindosKbFileTreeNode[] = [];
  for (const filePath of files) {
    const parts = filePath.split('/').filter(Boolean);
    let level = root;
    for (let index = 0; index < parts.length; index += 1) {
      const name = parts[index]!;
      const isFile = index === parts.length - 1;
      let node = level.find((entry) => entry.name === name);
      if (!node) {
        node = { name, type: isFile ? 'file' : 'directory', ...(isFile ? {} : { children: [] }) };
        level.push(node);
      }
      if (!isFile) level = node.children ?? (node.children = []);
    }
  }
  return root;
}

function writeText(mindRoot: string, filePath: string, content: string): void {
  const absolute = resolveExistingSafe(mindRoot, filePath);
  mkdirSync(dirname(absolute), { recursive: true });
  const temporary = resolveSafe(mindRoot, `${filePath}.automation-${process.pid}.tmp`);
  writeFileSync(temporary, content, { encoding: 'utf-8', mode: 0o600 });
  renameSync(temporary, absolute);
}

function readText(mindRoot: string, filePath: string): string {
  return readFileSync(resolveExistingSafe(mindRoot, filePath), 'utf-8');
}

function appendSeparator(absolute: string): string {
  if (!existsSync(absolute) || statSync(absolute).size === 0) return '';
  return appendSeparatorFor(readFileSync(absolute, 'utf-8'));
}

function assertLeafName(value: string): void {
  if (!value || value === '.' || value === '..' || value.includes('/') || value.includes('\\')) {
    throw new Error('Invalid file name.');
  }
}


function gitLog(mindRoot: string, filePath: string, limit: number) {
  const output = execFileSync('git', ['log', `-n${Math.max(1, Math.min(limit, 50))}`, '--format=%H%x00%aI%x00%s%x00%an', '--', filePath], {
    cwd: mindRoot,
    encoding: 'utf-8',
  }).trim();
  if (!output) return [];
  return output.split('\n').map((line) => {
    const [hash = '', date = '', message = '', author = ''] = line.split('\0');
    return { hash, date, message, author };
  });
}

function appendCsvRow(mindRoot: string, filePath: string, row: string[]): { newRowCount: number } {
  if (!filePath.toLowerCase().endsWith('.csv')) throw new Error('CSV row append requires a .csv file.');
  const absolute = resolveExistingSafe(mindRoot, filePath);
  mkdirSync(dirname(absolute), { recursive: true });
  const encoded = row.map((cell) => /[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell).join(',');
  // CSV rows need only a line break, never the blank line Markdown appends get.
  const csvSeparator = existsSync(absolute) && statSync(absolute).size > 0 && !readFileSync(absolute, 'utf-8').endsWith('\n') ? '\n' : '';
  appendFileSync(absolute, `${csvSeparator}${encoded}\n`, 'utf-8');
  const newRowCount = readFileSync(absolute, 'utf-8').split(/\r?\n/).filter(Boolean).length;
  return { newRowCount };
}

function readSkillContent(
  name: string,
  input: { mindRoot: string; settings: MindosRuntimeSettings; runtimeRoot?: string; homeDir?: string },
): string | null {
  if (!/^[A-Za-z0-9._:-]{1,120}$/.test(name)) return null;
  for (const root of getSkillRootsFromRuntime(input)) {
    if (!existsSync(root.path)) continue;
    const file = resolveExistingSafe(root.path, `${name}/SKILL.md`);
    if (existsSync(file)) return readFileSync(file, 'utf-8');
  }
  return null;
}
