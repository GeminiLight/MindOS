import { describe, expect, it, vi } from 'vitest';
import { handleObsidianMigrationReport, resetObsidianMigrationReportCacheForTests } from './obsidian-migration.js';

type Library = Map<string, string>;

function services(library: Library, extra: Record<string, unknown> = {}) {
  return {
    collectAllFiles: vi.fn(() => [...library.keys()]),
    readTextFile: vi.fn((path: string) => {
      const content = library.get(path);
      if (content === undefined) throw new Error(`ENOENT: ${path}`);
      return content;
    }),
    readObsidianConfig: vi.fn(() => null),
    ...extra,
  };
}

describe('handleObsidianMigrationReport', () => {
  it('reports dialects across markdown files and counts canvases', () => {
    resetObsidianMigrationReportCacheForTests();
    const lib: Library = new Map([
      ['A.md', 'status:: active\n[[B]]'],
      ['B.md', '- [ ] x 📅 2026-11-10'],
      ['Board.canvas', '{"nodes":[],"edges":[]}'],
      ['pic.png', 'binary'],
    ]);
    const res = handleObsidianMigrationReport(services(lib));
    expect(res.status).toBe(200);
    const body = res.body as { vault: { notes: number; canvases: number }; dialects: Array<{ id: string }> };
    expect(body.vault).toMatchObject({ notes: 2, canvases: 1 });
    expect(body.dialects.map((d) => d.id)).toEqual(expect.arrayContaining(['wikilink', 'canvas', 'dataview-inline-field', 'tasks-metadata']));
  });

  it('includes the plugin inventory when a vault config is readable', () => {
    resetObsidianMigrationReportCacheForTests();
    const res = handleObsidianMigrationReport(services(new Map([['A.md', 'x']]), {
      readObsidianConfig: () => ({ plugins: [{ id: 'dataview', name: 'Dataview' }], enabledIds: ['dataview'] }),
    }));
    const body = res.body as { vault: { isObsidianVault: boolean }; plugins: Array<{ id: string; enabled: boolean }> };
    expect(body.vault.isObsidianVault).toBe(true);
    expect(body.plugins).toEqual([expect.objectContaining({ id: 'dataview', enabled: true })]);
  });

  it('skips unreadable files instead of failing the report', () => {
    resetObsidianMigrationReportCacheForTests();
    const s = services(new Map([['A.md', '[[x]]']]));
    s.collectAllFiles.mockReturnValue(['A.md', 'Gone.md']);
    const res = handleObsidianMigrationReport(s);
    expect(res.status).toBe(200);
    expect((res.body as { vault: { notes: number; skipped: number } }).vault).toMatchObject({ notes: 1, skipped: 1 });
  });

  it('skips binary files saved with a .md extension', () => {
    resetObsidianMigrationReportCacheForTests();
    const noise = '%PDF-1.7 ' + '\u0003<%\u0016x%> #G '.repeat(200);
    const res = handleObsidianMigrationReport(services(new Map([['Paper.md', noise], ['Real.md', '#project']])));
    const body = res.body as { vault: { notes: number; skipped: number }; dialects: Array<{ id: string; occurrences: number }> };
    expect(body.vault).toMatchObject({ notes: 1, skipped: 1 });
    expect(body.dialects.find((d) => d.id === 'tag')?.occurrences).toBe(1);
    expect(body.dialects.some((d) => d.id === 'templater')).toBe(false);
  });

  it('skips files over the size budget', () => {
    resetObsidianMigrationReportCacheForTests();
    const huge = 'status:: x\n'.repeat(300_000);
    const res = handleObsidianMigrationReport(services(new Map([['Huge.md', huge], ['Small.md', 'a:: b']])));
    const body = res.body as { vault: { notes: number; skipped: number } };
    expect(body.vault).toMatchObject({ notes: 1, skipped: 1 });
  });

  it('reuses the report while the tree version is unchanged', () => {
    resetObsidianMigrationReportCacheForTests();
    let version = 1;
    const s = services(new Map([['A.md', 'x']]), { getTreeVersion: () => version });
    handleObsidianMigrationReport(s);
    handleObsidianMigrationReport(s);
    expect(s.collectAllFiles).toHaveBeenCalledTimes(1);
    version = 2;
    handleObsidianMigrationReport(s);
    expect(s.collectAllFiles).toHaveBeenCalledTimes(2);
  });

  it('still reports when the vault config cannot be read', () => {
    resetObsidianMigrationReportCacheForTests();
    const res = handleObsidianMigrationReport(services(new Map([['A.md', 'x']]), {
      readObsidianConfig: () => { throw new Error('EACCES'); },
    }));
    expect(res.status).toBe(200);
    expect((res.body as { vault: { isObsidianVault: boolean } }).vault.isObsidianVault).toBe(false);
  });

  it('handles an empty vault', () => {
    resetObsidianMigrationReportCacheForTests();
    const res = handleObsidianMigrationReport(services(new Map()));
    expect(res.body).toMatchObject({ dialects: [], plugins: [], vault: { notes: 0, canvases: 0 } });
  });
});
