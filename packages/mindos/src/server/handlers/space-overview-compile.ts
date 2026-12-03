import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { resolveExistingSafe } from '../../foundation/security/index.js';

/**
 * Space Overview compiler behind `POST /api/space-overview`: reads a Space's
 * files, asks the configured model for a README overview and writes it with a
 * compile-metadata footer. Incremental when the README carries a previous
 * compile timestamp and at most half of the files changed since; untouched
 * when nothing changed. The model call is injected (the route uses the core
 * tool-free runtime model client shared with Echo).
 */

const MAX_FILES = 80;
const MAX_CHARS_PER_FILE = 800;
const MAX_TOTAL_CHARS = 40_000;
/** Above this changed-file ratio the README is rewritten from scratch. */
const INCREMENTAL_THRESHOLD = 0.5;
const COMPILE_META_RE = /<!-- mindos:compiled (\S+) files:(\d+) -->/;

export type SpaceFilePreview = { name: string; preview: string };

export interface CompileResult {
  content: string;
  /** True when no files changed since last compile — README untouched. */
  unchanged?: boolean;
  stats: {
    fileCount: number;
    totalChars: number;
    spaceName: string;
    /** Number of changed files (incremental mode) or total files (full mode). */
    scannedFiles: number;
    mode: 'full' | 'incremental' | 'unchanged';
  };
}

export interface CompileError {
  code: 'no_api_key' | 'no_files' | 'llm_error';
  message: string;
}

export interface CompileMeta {
  timestamp: string;
  fileCount: number;
}

export type SpaceOverviewCompileDeps = {
  mindRoot: string;
  /** Mind-root-relative paths of every file (the host tree cache). */
  collectAllFiles(): string[];
  /** One tool-free completion; returns the model text. */
  complete(prompt: string, signal?: AbortSignal): Promise<string>;
  /** Called after the README is written so tree caches refresh. */
  onWritten?(): void;
};

export const SPACE_OVERVIEW_NO_API_KEY_MESSAGE = 'No AI API key configured. Go to Settings to add one.';

export function isCompileError(result: CompileResult | CompileError): result is CompileError {
  return 'code' in result;
}

export function parseCompileMeta(content: string): CompileMeta | null {
  const match = content.match(COMPILE_META_RE);
  if (!match) return null;
  return { timestamp: match[1]!, fileCount: parseInt(match[2]!, 10) };
}

export function stripCompileMeta(content: string): string {
  return content.replace(/\n?<!-- mindos:compiled \S+ files:\d+ -->\s*$/, '');
}

export function appendCompileMeta(content: string, meta: CompileMeta): string {
  const cleaned = stripCompileMeta(content).trimEnd();
  return `${cleaned}\n\n<!-- mindos:compiled ${meta.timestamp} files:${meta.fileCount} -->\n`;
}

function spacePrefix(space: string): string {
  return space.endsWith('/') ? space : `${space}/`;
}

function eligibleSpaceFiles(allFiles: string[], space: string, excludeReadme: boolean): string[] {
  const prefix = spacePrefix(space);
  return allFiles
    .filter((file) => file.startsWith(prefix))
    .filter((file) => /\.(md|csv|txt)$/i.test(file))
    .filter((file) => {
      const base = posix.basename(file);
      return base !== 'INSTRUCTION.md' && base !== 'CONFIG.json' && !(excludeReadme && base === 'README.md');
    });
}

function readPreview(mindRoot: string, filePath: string): string {
  const content = readFileSync(resolveExistingSafe(mindRoot, filePath), 'utf-8');
  const trimmed = content.slice(0, MAX_CHARS_PER_FILE);
  return trimmed.length < content.length ? `${trimmed}\n...(truncated)` : trimmed;
}

/** File previews of a Space for the full-compile prompt (README included, capped). */
export function collectSpaceFiles(mindRoot: string, allFiles: string[], space: string): SpaceFilePreview[] {
  const prefix = spacePrefix(space);
  let totalChars = 0;
  const result: SpaceFilePreview[] = [];
  for (const filePath of eligibleSpaceFiles(allFiles, space, false).slice(0, MAX_FILES)) {
    if (totalChars >= MAX_TOTAL_CHARS) break;
    try {
      const preview = readPreview(mindRoot, filePath);
      totalChars += preview.length;
      result.push({ name: filePath.slice(prefix.length), preview });
    } catch {
      // skip unreadable files
    }
  }
  return result;
}

/** Files modified after `sinceTimestamp`, plus the eligible-file total (README excluded). */
export function collectChangedFiles(
  mindRoot: string,
  allFiles: string[],
  space: string,
  sinceTimestamp: string,
): { changed: SpaceFilePreview[]; total: number } {
  const prefix = spacePrefix(space);
  const spaceFiles = eligibleSpaceFiles(allFiles, space, true);
  const sinceMs = new Date(sinceTimestamp).getTime();
  const changed: SpaceFilePreview[] = [];
  let totalChars = 0;
  for (const filePath of spaceFiles) {
    if (changed.length >= MAX_FILES || totalChars >= MAX_TOTAL_CHARS) break;
    try {
      if (statSync(resolveExistingSafe(mindRoot, filePath)).mtimeMs <= sinceMs) continue;
      const preview = readPreview(mindRoot, filePath);
      totalChars += preview.length;
      changed.push({ name: filePath.slice(prefix.length), preview });
    } catch {
      // skip unreadable files
    }
  }
  return { changed, total: spaceFiles.length };
}

function detectLanguage(texts: string[]): 'zh' | 'en' {
  const sample = texts.join(' ').slice(0, 2000);
  const cjkCount = (sample.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  return cjkCount > sample.length * 0.05 ? 'zh' : 'en';
}

function formatFileList(files: SpaceFilePreview[]): string {
  return files.map((file) => `### ${file.name}\n${file.preview}`).join('\n\n');
}

function buildPrompt(spaceName: string, files: SpaceFilePreview[], lang: 'zh' | 'en'): string {
  const fileList = formatFileList(files);
  if (lang === 'zh') {
    return `你是一位知识库策展人。请分析以下 "${spaceName}" 空间中的文件，生成一份简洁实用的 README.md。

要求：
1. 以 "# ${spaceName}" 作为标题，下面一句话概括这个空间的核心主题
2. 用 "## 核心主题" 列出发现的 3-7 个关键主题（每个用一行 bullet point）
3. 用 "## 重要文件" 列出 3-5 个最重要的文件及其简要说明
4. 用 "## 知识地图" 用 2-3 句话描述这些知识之间的关联和整体脉络
5. 保持简洁（200-400 字），使用 Markdown 格式
6. 不要虚构不存在的内容，严格基于提供的文件内容

空间中的文件（共 ${files.length} 个）：

${fileList}`;
  }

  return `You are a knowledge base curator. Analyze the following files in the "${spaceName}" Space and generate a concise, useful README.md.

Requirements:
1. Start with "# ${spaceName}" as the title, followed by a one-line description of the Space's core theme
2. Add "## Key Topics" with 3-7 key topics found (one bullet point each)
3. Add "## Notable Files" listing 3-5 most important files with brief descriptions
4. Add "## Knowledge Map" with 2-3 sentences describing how these topics connect
5. Keep it concise (200-400 words), use Markdown formatting
6. Do NOT fabricate content — strictly base on the provided file contents

Files in this Space (${files.length} total):

${fileList}`;
}

function buildIncrementalPrompt(spaceName: string, existingReadme: string, changedFiles: SpaceFilePreview[], lang: 'zh' | 'en'): string {
  const fileList = formatFileList(changedFiles);
  if (lang === 'zh') {
    return `你是一位知识库策展人。"${spaceName}" 空间的部分文件已更新。请基于现有的 README 和变更文件，生成更新后的完整 README.md。

要求：
1. 保持原有结构（标题、核心主题、重要文件、知识地图）
2. 整合变更文件的新内容，更新相关段落
3. 如果变更文件引入了新主题，添加到核心主题中
4. 如果变更文件替代了旧内容，更新重要文件列表
5. 保持简洁（200-400 字），使用 Markdown 格式
6. 不要虚构不存在的内容

现有 README：
${stripCompileMeta(existingReadme)}

变更的文件（共 ${changedFiles.length} 个）：

${fileList}`;
  }

  return `You are a knowledge base curator. Some files in the "${spaceName}" Space have been updated. Generate an updated full README.md based on the existing README and the changed files.

Requirements:
1. Keep the existing structure (title, key topics, notable files, knowledge map)
2. Integrate new content from changed files into relevant sections
3. If changed files introduce new topics, add them to Key Topics
4. If changed files replace old content, update the Notable Files list
5. Keep it concise (200-400 words), use Markdown formatting
6. Do NOT fabricate content

Existing README:
${stripCompileMeta(existingReadme)}

Changed files (${changedFiles.length} total):

${fileList}`;
}

async function generateAndWrite(
  deps: SpaceOverviewCompileDeps,
  readmePath: string,
  prompt: string,
  signal: AbortSignal | undefined,
  stats: Omit<CompileResult['stats'], 'spaceName'> & { spaceName: string },
): Promise<CompileResult | CompileError> {
  try {
    const content = await deps.complete(prompt, signal);
    if (!content.trim()) return { code: 'llm_error', message: 'AI returned empty response.' };
    const finalContent = appendCompileMeta(content, { timestamp: new Date().toISOString(), fileCount: stats.fileCount });
    writeFileSync(readmePath, finalContent, 'utf-8');
    deps.onWritten?.();
    return { content: finalContent, stats };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { code: 'llm_error', message: message.slice(0, 300) };
  }
}

/**
 * Generates (or incrementally updates) `<space>/README.md`. The caller checks
 * that a model is configured first. Throws when `space` escapes the mind root.
 */
export async function compileSpaceOverview(
  space: string,
  deps: SpaceOverviewCompileDeps,
  signal?: AbortSignal,
): Promise<CompileResult | CompileError> {
  const { mindRoot } = deps;
  resolveExistingSafe(mindRoot, space);
  const spaceName = posix.basename(space) || space;
  const readmePath = resolveExistingSafe(mindRoot, posix.join(space, 'README.md'));
  const allFiles = deps.collectAllFiles();

  let existingReadme = '';
  let meta: CompileMeta | null = null;
  try {
    existingReadme = readFileSync(readmePath, 'utf-8');
    meta = parseCompileMeta(existingReadme);
  } catch { /* no existing README, full compile */ }

  if (meta) {
    const { changed, total } = collectChangedFiles(mindRoot, allFiles, space, meta.timestamp);
    if (changed.length === 0) {
      return {
        content: existingReadme,
        unchanged: true,
        stats: { fileCount: total, totalChars: 0, spaceName, scannedFiles: 0, mode: 'unchanged' },
      };
    }
    if (changed.length / total <= INCREMENTAL_THRESHOLD) {
      const prompt = buildIncrementalPrompt(spaceName, existingReadme, changed, detectLanguage(changed.map((file) => file.preview)));
      return generateAndWrite(deps, readmePath, prompt, signal, {
        fileCount: total,
        totalChars: changed.reduce((sum, file) => sum + file.preview.length, 0),
        spaceName,
        scannedFiles: changed.length,
        mode: 'incremental',
      });
    }
    // More than half changed: fall through to a full compile.
  }

  const files = collectSpaceFiles(mindRoot, allFiles, space);
  if (files.length === 0) return { code: 'no_files', message: 'This Space has no files to analyze.' };
  const prompt = buildPrompt(spaceName, files, detectLanguage(files.map((file) => file.preview)));
  return generateAndWrite(deps, readmePath, prompt, signal, {
    fileCount: files.length,
    totalChars: files.reduce((sum, file) => sum + file.preview.length, 0),
    spaceName,
    scannedFiles: files.length,
    mode: 'full',
  });
}
