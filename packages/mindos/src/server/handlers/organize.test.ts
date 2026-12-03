import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { organizeAfterImport } from './organize.js';

function mkTempMindRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mindos-test-'));
}

function cleanupMindRoot(mindRoot: string): void {
  fs.rmSync(mindRoot, { recursive: true, force: true });
}

function seedFile(mindRoot: string, relativePath: string, content: string): void {
  const abs = path.join(mindRoot, relativePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function readSeeded(mindRoot: string, relativePath: string): string {
  return fs.readFileSync(path.join(mindRoot, relativePath), 'utf-8');
}

describe('organizeAfterImport', () => {
  let mindRoot: string;

  beforeEach(() => { mindRoot = mkTempMindRoot(); });
  afterEach(() => { cleanupMindRoot(mindRoot); });

  it('appends entries to existing README.md', () => {
    seedFile(mindRoot, 'Notes/INSTRUCTION.md', '# Notes');
    seedFile(mindRoot, 'Notes/README.md', '# Notes Index\n');
    seedFile(mindRoot, 'Notes/imported.md', '# Imported');

    const result = organizeAfterImport(mindRoot, ['Notes/imported.md'], 'Notes');

    expect(result.readmeUpdated).toBe(true);
    const readme = readSeeded(mindRoot, 'Notes/README.md');
    expect(readme).toContain('[imported.md](./imported.md)');
  });

  it('does not create README if it does not exist', () => {
    seedFile(mindRoot, 'Notes/INSTRUCTION.md', '# Notes');
    seedFile(mindRoot, 'Notes/imported.md', '# Imported');

    const result = organizeAfterImport(mindRoot, ['Notes/imported.md'], 'Notes');
    expect(result.readmeUpdated).toBe(false);
  });

  it('does not update README through a symlinked target space outside mindRoot', () => {
    const outsideRoot = `${mindRoot}-outside`;
    fs.mkdirSync(outsideRoot, { recursive: true });
    fs.writeFileSync(path.join(outsideRoot, 'README.md'), '# Outside\n', 'utf-8');
    fs.symlinkSync(outsideRoot, path.join(mindRoot, 'Linked'), 'dir');

    try {
      const result = organizeAfterImport(mindRoot, ['Linked/imported.md'], 'Linked');
      expect(result.readmeUpdated).toBe(false);
      expect(fs.readFileSync(path.join(outsideRoot, 'README.md'), 'utf-8')).toBe('# Outside\n');
    } finally {
      fs.rmSync(outsideRoot, { recursive: true, force: true });
    }
  });

  it('skips readme update for root imports (empty targetSpace)', () => {
    seedFile(mindRoot, 'README.md', '# Root');
    seedFile(mindRoot, 'file.md', '# File');

    const result = organizeAfterImport(mindRoot, ['file.md'], '');
    expect(result.readmeUpdated).toBe(false);
  });

  it('finds related files by keyword matching', () => {
    seedFile(mindRoot, 'Notes/INSTRUCTION.md', '# Notes');
    seedFile(mindRoot, 'Notes/README.md', '# Notes');
    seedFile(mindRoot, 'existing.md', '# Document about machine learning and neural networks');
    seedFile(mindRoot, 'Notes/machine-learning-guide.md', '# ML Guide');

    const result = organizeAfterImport(
      mindRoot,
      ['Notes/machine-learning-guide.md'],
      'Notes',
    );

    const relatedPaths = result.relatedFiles.map(f => f.path);
    expect(relatedPaths).toContain('existing.md');
  });

  it('limits related files to 10', () => {
    seedFile(mindRoot, 'Space/INSTRUCTION.md', '# Space');
    seedFile(mindRoot, 'Space/README.md', '# Space');
    for (let i = 0; i < 15; i++) {
      seedFile(mindRoot, `related-${i}.md`, 'topic keyword content');
    }
    seedFile(mindRoot, 'Space/topic-keyword-file.md', '# Topic');

    const result = organizeAfterImport(
      mindRoot,
      ['Space/topic-keyword-file.md'],
      'Space',
    );
    expect(result.relatedFiles.length).toBeLessThanOrEqual(10);
  });

  it('does not include created files in related files', () => {
    seedFile(mindRoot, 'Notes/INSTRUCTION.md', '# Notes');
    seedFile(mindRoot, 'Notes/README.md', '# Notes');
    seedFile(mindRoot, 'Notes/new-file.md', '# content about new file');

    const result = organizeAfterImport(
      mindRoot,
      ['Notes/new-file.md'],
      'Notes',
    );
    const relatedPaths = result.relatedFiles.map(f => f.path);
    expect(relatedPaths).not.toContain('Notes/new-file.md');
  });

  it('handles gracefully when mindRoot is invalid', () => {
    const result = organizeAfterImport('/nonexistent-path-xyz', ['file.md'], 'Space');
    expect(result.readmeUpdated).toBe(false);
    expect(result.relatedFiles).toEqual([]);
  });
});
