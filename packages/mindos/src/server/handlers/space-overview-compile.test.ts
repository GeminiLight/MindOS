import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  appendCompileMeta,
  collectChangedFiles,
  collectSpaceFiles,
  parseCompileMeta,
  stripCompileMeta,
} from './space-overview-compile.js';

// Ported from the Web `__tests__/compile/*` suites when the compiler moved to core.

function mkTempMindRoot(): string {
  return mkdtempSync(join(tmpdir(), 'mindos-space-overview-'));
}

function cleanupMindRoot(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

function seedFile(root: string, relativePath: string, content: string): void {
  const file = join(root, relativePath);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, 'utf-8');
}

/** Mind-root-relative file list, standing in for the host tree cache. */
function walk(root: string, prefix = ''): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) results.push(...walk(root, rel));
    else results.push(rel);
  }
  return results;
}

describe('parseCompileMeta', () => {
  it('parses valid compile metadata comment', () => {
    const content = '# Hello\n\nSome content\n\n<!-- mindos:compiled 2026-04-10T12:00:00Z files:25 -->\n';
    const meta = parseCompileMeta(content);
    expect(meta).toEqual({ timestamp: '2026-04-10T12:00:00Z', fileCount: 25 });
  });

  it('returns null for content without metadata', () => {
    const content = '# Hello\n\nNo metadata here.';
    expect(parseCompileMeta(content)).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(parseCompileMeta('')).toBeNull();
  });

  it('parses metadata with different file counts', () => {
    const content = '<!-- mindos:compiled 2026-01-01T00:00:00Z files:0 -->';
    const meta = parseCompileMeta(content);
    expect(meta).toEqual({ timestamp: '2026-01-01T00:00:00Z', fileCount: 0 });
  });

  it('parses metadata embedded in content', () => {
    const content = '# Title\n\nBody text.\n\n## Section\n\nMore text.\n\n<!-- mindos:compiled 2026-04-10T08:30:00.000Z files:42 -->\n';
    const meta = parseCompileMeta(content);
    expect(meta).toEqual({ timestamp: '2026-04-10T08:30:00.000Z', fileCount: 42 });
  });
});

describe('stripCompileMeta', () => {
  it('removes trailing compile metadata', () => {
    const content = '# Hello\n\nContent\n\n<!-- mindos:compiled 2026-04-10T12:00:00Z files:25 -->\n';
    const result = stripCompileMeta(content);
    // trimEnd in appendCompileMeta handles trailing whitespace, stripCompileMeta just removes the comment
    expect(result).not.toContain('mindos:compiled');
    expect(result.trim()).toBe('# Hello\n\nContent');
  });

  it('returns content unchanged when no metadata', () => {
    const content = '# Hello\n\nContent';
    expect(stripCompileMeta(content)).toBe(content);
  });

  it('handles empty string', () => {
    expect(stripCompileMeta('')).toBe('');
  });
});

describe('appendCompileMeta', () => {
  it('appends metadata to clean content', () => {
    const content = '# Hello\n\nContent';
    const result = appendCompileMeta(content, { timestamp: '2026-04-10T12:00:00Z', fileCount: 10 });
    expect(result).toBe('# Hello\n\nContent\n\n<!-- mindos:compiled 2026-04-10T12:00:00Z files:10 -->\n');
  });

  it('replaces existing metadata', () => {
    const content = '# Hello\n\nContent\n\n<!-- mindos:compiled 2026-01-01T00:00:00Z files:5 -->\n';
    const result = appendCompileMeta(content, { timestamp: '2026-04-10T12:00:00Z', fileCount: 20 });
    expect(result).toBe('# Hello\n\nContent\n\n<!-- mindos:compiled 2026-04-10T12:00:00Z files:20 -->\n');
  });

  it('handles content with trailing whitespace', () => {
    const content = '# Hello\n\nContent\n\n  ';
    const result = appendCompileMeta(content, { timestamp: '2026-04-10T12:00:00Z', fileCount: 3 });
    expect(result).toContain('<!-- mindos:compiled 2026-04-10T12:00:00Z files:3 -->');
  });
});

describe('collectSpaceFiles', () => {
  let mindRoot: string;

  beforeEach(() => {
    mindRoot = mkTempMindRoot();
  });
  afterEach(() => { cleanupMindRoot(mindRoot); });

  it('returns empty for Space with no files', () => {
    seedFile(mindRoot, 'Research/INSTRUCTION.md', '# Rules');
    const files = collectSpaceFiles(mindRoot, walk(mindRoot), 'Research');
    expect(files).toEqual([]);
  });

  it('collects .md files but excludes INSTRUCTION.md and CONFIG.json', () => {
    seedFile(mindRoot, 'Research/INSTRUCTION.md', '# Rules');
    seedFile(mindRoot, 'Research/README.md', '# Overview');
    seedFile(mindRoot, 'Research/CONFIG.json', '{}');
    seedFile(mindRoot, 'Research/paper1.md', '# Paper 1\nContent here');
    seedFile(mindRoot, 'Research/paper2.md', '# Paper 2\nMore content');
    const files = collectSpaceFiles(mindRoot, walk(mindRoot), 'Research');
    expect(files.length).toBe(3);
    const names = files.map(f => f.name).sort();
    expect(names).toEqual(['README.md', 'paper1.md', 'paper2.md']);
  });

  it('includes nested files with relative paths', () => {
    seedFile(mindRoot, 'Research/INSTRUCTION.md', '# Rules');
    seedFile(mindRoot, 'Research/sub/deep.md', '# Deep');
    const files = collectSpaceFiles(mindRoot, walk(mindRoot), 'Research');
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('sub/deep.md');
  });

  it('truncates long file content', () => {
    const longContent = 'x'.repeat(2000);
    seedFile(mindRoot, 'Research/INSTRUCTION.md', '# Rules');
    seedFile(mindRoot, 'Research/big.md', longContent);
    const files = collectSpaceFiles(mindRoot, walk(mindRoot), 'Research');
    expect(files[0].preview.length).toBeLessThan(longContent.length);
    expect(files[0].preview).toContain('...(truncated)');
  });

  it('respects max file limit', () => {
    seedFile(mindRoot, 'Huge/INSTRUCTION.md', '# Rules');
    for (let i = 0; i < 100; i++) {
      seedFile(mindRoot, `Huge/file${String(i).padStart(3, '0')}.md`, `# File ${i}`);
    }
    const files = collectSpaceFiles(mindRoot, walk(mindRoot), 'Huge');
    expect(files.length).toBeLessThanOrEqual(80);
  });

  it('includes .csv files', () => {
    seedFile(mindRoot, 'Data/INSTRUCTION.md', '# Rules');
    seedFile(mindRoot, 'Data/records.csv', 'name,value\nfoo,1\nbar,2');
    const files = collectSpaceFiles(mindRoot, walk(mindRoot), 'Data');
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('records.csv');
  });

  it('handles Space with trailing slash', () => {
    seedFile(mindRoot, 'Notes/INSTRUCTION.md', '# Rules');
    seedFile(mindRoot, 'Notes/idea.md', '# Idea');
    const files = collectSpaceFiles(mindRoot, walk(mindRoot), 'Notes/');
    expect(files).toHaveLength(1);
  });
});

describe('collectChangedFiles', () => {
  let mindRoot: string;

  beforeEach(() => {
    mindRoot = mkTempMindRoot();
  });
  afterEach(() => { cleanupMindRoot(mindRoot); });

  it('returns all files when all are newer than timestamp', () => {
    seedFile(mindRoot, 'Space/INSTRUCTION.md', '# Rules');
    seedFile(mindRoot, 'Space/file1.md', '# File 1');
    seedFile(mindRoot, 'Space/file2.md', '# File 2');

    // Use a timestamp from the past
    const pastTime = new Date(Date.now() - 86400_000).toISOString();
    const { changed, total } = collectChangedFiles(mindRoot, walk(mindRoot), 'Space', pastTime);
    expect(changed.length).toBe(2); // file1 + file2 (INSTRUCTION.md excluded)
    expect(total).toBe(2);
  });

  it('returns empty when no files changed since timestamp', () => {
    seedFile(mindRoot, 'Space/INSTRUCTION.md', '# Rules');
    seedFile(mindRoot, 'Space/old.md', '# Old');

    // Use a future timestamp
    const futureTime = new Date(Date.now() + 86400_000).toISOString();
    const { changed, total } = collectChangedFiles(mindRoot, walk(mindRoot), 'Space', futureTime);
    expect(changed.length).toBe(0);
    expect(total).toBe(1); // old.md still counted in total
  });

  it('returns only changed files when some are newer', async () => {
    seedFile(mindRoot, 'Space/INSTRUCTION.md', '# Rules');
    seedFile(mindRoot, 'Space/old.md', '# Old file');

    // Set old file mtime to past
    const oldPath = join(mindRoot, 'Space/old.md');
    const pastTime = new Date(Date.now() - 86400_000);
    utimesSync(oldPath, pastTime, pastTime);

    // Record the "compile" time as slightly before now
    const compileTime = new Date(Date.now() - 1000).toISOString();

    // Create a new file after compile time
    seedFile(mindRoot, 'Space/new.md', '# New file');

    const { changed, total } = collectChangedFiles(mindRoot, walk(mindRoot), 'Space', compileTime);
    expect(total).toBe(2); // old.md + new.md
    expect(changed.length).toBe(1);
    expect(changed[0].name).toBe('new.md');
  });

  it('excludes INSTRUCTION.md and CONFIG.json from results', () => {
    seedFile(mindRoot, 'Space/INSTRUCTION.md', '# Rules');
    seedFile(mindRoot, 'Space/CONFIG.json', '{}');
    seedFile(mindRoot, 'Space/note.md', '# Note');

    const pastTime = new Date(Date.now() - 86400_000).toISOString();
    const { changed, total } = collectChangedFiles(mindRoot, walk(mindRoot), 'Space', pastTime);
    expect(total).toBe(1);
    expect(changed.length).toBe(1);
    expect(changed[0].name).toBe('note.md');
  });

  it('handles Space with no files', () => {
    seedFile(mindRoot, 'Empty/INSTRUCTION.md', '# Rules');
    const pastTime = new Date(Date.now() - 86400_000).toISOString();
    const { changed, total } = collectChangedFiles(mindRoot, walk(mindRoot), 'Empty', pastTime);
    expect(changed.length).toBe(0);
    expect(total).toBe(0);
  });
});
