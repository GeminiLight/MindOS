import { describe, expect, it } from 'vitest';
import { countDialects, isLikelyBinaryText, OBSIDIAN_DIALECTS } from './dialects.js';
import { buildObsidianMigrationReport } from './migration-report.js';

const counts = (content: string, path = 'Note.md') => countDialects(content, path);

describe('countDialects', () => {
  describe('core Obsidian syntax', () => {
    it('counts wiki links and embeds separately', () => {
      expect(counts('[[A]] [[B|b]] ![[C]] ![[pic.png]]')).toMatchObject({ wikilink: 2, embed: 2 });
    });

    it('counts callouts, tags and block ids', () => {
      const md = '> [!note] T\n> body\n\n#project text #work/a\n\npara ^bid\n';
      expect(counts(md)).toMatchObject({ callout: 1, tag: 2, 'block-id': 1 });
    });
  });

  describe('plugin dialects', () => {
    it('counts Dataview inline fields at line start, in lists and in brackets', () => {
      const md = 'status:: active\n- owner:: me\nA sentence [due:: 2026-01-01] and (rating:: 5).\n';
      expect(counts(md)['dataview-inline-field']).toBe(4);
    });

    it('counts Dataview and DataviewJS query blocks', () => {
      const md = '```dataview\nTABLE x\n```\n\n```dataviewjs\ndv.table()\n```\n\n```dataview\nLIST\n```';
      expect(counts(md)).toMatchObject({ 'dataview-query': 2, dataviewjs: 1 });
    });

    it('counts Tasks metadata on task lines only', () => {
      const md = '- [ ] write 📅 2026-11-10\n- [x] done ✅ 2026-11-01 🔁 every week\n- [ ] plain\nnot a task 📅 2026-01-01\n';
      expect(counts(md)['tasks-metadata']).toBe(2);
    });

    it('counts Tasks query blocks', () => {
      expect(counts('```tasks\nnot done\n```')['tasks-query']).toBe(1);
    });

    it('counts Templater tags', () => {
      expect(counts('Date: <% tp.date.now() %>\n<%* tR += "x" %>\n')['templater']).toBe(2);
    });

    it('detects a Kanban board from frontmatter', () => {
      expect(counts('---\nkanban-plugin: basic\n---\n## Todo\n- [ ] a\n')['kanban']).toBe(1);
    });

    it('detects an Excalidraw drawing by frontmatter or file name', () => {
      expect(counts('---\nexcalidraw-plugin: parsed\n---\n')['excalidraw']).toBe(1);
      expect(counts('anything', 'Drawings/Sketch.excalidraw.md')['excalidraw']).toBe(1);
    });

    it('counts Admonition blocks', () => {
      expect(counts('```ad-note\nhi\n```\n```ad-warning\nx\n```')['admonition']).toBe(2);
    });
  });

  describe('boundary cases', () => {
    it('ignores dialect syntax inside unrelated code fences', () => {
      const md = '```md\nstatus:: active\n- [ ] x 📅 2026-01-01\n[[Link]] #tag <% tp.x %>\n```\n';
      const result = counts(md);
      expect(result['dataview-inline-field'] ?? 0).toBe(0);
      expect(result['tasks-metadata'] ?? 0).toBe(0);
      expect(result.wikilink ?? 0).toBe(0);
      expect(result.tag ?? 0).toBe(0);
      expect(result.templater ?? 0).toBe(0);
    });

    it('ignores syntax inside inline code', () => {
      expect(counts('use `status:: x` and `#tag`').tag ?? 0).toBe(0);
      expect(counts('use `status:: x`')['dataview-inline-field'] ?? 0).toBe(0);
    });

    it('does not read frontmatter keys as inline fields', () => {
      expect(counts('---\ntitle:: weird\n---\nbody')['dataview-inline-field'] ?? 0).toBe(0);
    });

    it('does not count a plain double colon in prose', () => {
      expect(counts('C++ uses std::vector and a::b.')['dataview-inline-field'] ?? 0).toBe(0);
    });

    it('returns only non-zero counts for an empty file', () => {
      expect(counts('')).toEqual({});
    });

    it('handles unicode field names', () => {
      expect(counts('状态:: 进行中\n')['dataview-inline-field']).toBe(1);
    });
  });

  describe('error paths', () => {
    it('does not throw on odd input', () => {
      for (const odd of ['```', '---', '```dataview', '<%', '::', '- [', '\u0000']) {
        expect(() => counts(odd)).not.toThrow();
      }
    });

    it('does not read random bytes as Templater tags', () => {
      // Found on a real vault: a PDF saved with a .md extension produced
      // `<%...%>` spans out of binary noise.
      expect(counts('<%\u0016\u0003�\u0010x%> <%Q}\u000eW%>')['templater'] ?? 0).toBe(0);
    });

    it('requires whitespace after the Templater opening tag', () => {
      expect(counts('<%tp.x%>')['templater'] ?? 0).toBe(0);
      expect(counts('<% tp.x %> <%* code %> <%- tp.y -%>')['templater']).toBe(3);
    });
  });
});

describe('isLikelyBinaryText', () => {
  it('flags content with NUL bytes', () => {
    expect(isLikelyBinaryText('abc\u0000def')).toBe(true);
  });

  it('flags content dense with replacement characters', () => {
    expect(isLikelyBinaryText('%PDF-1.7 ' + '�\u0003x'.repeat(200))).toBe(true);
  });

  it('accepts ordinary prose, including CJK and emoji', () => {
    expect(isLikelyBinaryText('# 标题\n正文 🎉 with a tab\tand\r\nnewlines')).toBe(false);
  });

  it('tolerates an occasional replacement character', () => {
    expect(isLikelyBinaryText('mostly fine text '.repeat(100) + '�')).toBe(false);
  });

  it('accepts an empty string', () => {
    expect(isLikelyBinaryText('')).toBe(false);
  });
});

describe('OBSIDIAN_DIALECTS', () => {
  it('declares a mode and a current status for every dialect', () => {
    for (const dialect of OBSIDIAN_DIALECTS) {
      expect(dialect.mode, dialect.id).toMatch(/^(native|bridge|format|obsidian)$/);
      expect(dialect.status, dialect.id).toMatch(/^(supported|readable|not-yet|obsidian-only)$/);
    }
  });

  it('has unique ids', () => {
    const ids = OBSIDIAN_DIALECTS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('buildObsidianMigrationReport', () => {
  const files = [
    { path: 'A.md', content: '[[B]] #tag\nstatus:: active\n- [ ] x 📅 2026-11-10\n' },
    { path: 'B.md', content: '```dataview\nLIST\n```\nowner:: me\n' },
    { path: 'C.md', content: 'plain' },
  ];

  it('aggregates occurrences and file counts per dialect', () => {
    const report = buildObsidianMigrationReport({ files, canvasPaths: [], config: null });
    const field = report.dialects.find((d) => d.id === 'dataview-inline-field');
    expect(field).toMatchObject({ occurrences: 2, files: 2 });
    expect(field?.examples).toEqual(['A.md', 'B.md']);
  });

  it('omits dialects that never occur', () => {
    const report = buildObsidianMigrationReport({ files, canvasPaths: [], config: null });
    expect(report.dialects.some((d) => d.id === 'kanban')).toBe(false);
  });

  it('counts canvas files as a supported core format', () => {
    const report = buildObsidianMigrationReport({ files: [], canvasPaths: ['X.canvas', 'Y.canvas'], config: null });
    expect(report.dialects.find((d) => d.id === 'canvas')).toMatchObject({ occurrences: 2, files: 2, status: 'supported' });
  });

  it('sorts plugin dialects by how many files use them', () => {
    const report = buildObsidianMigrationReport({ files, canvasPaths: [], config: null });
    const plugin = report.dialects.filter((d) => d.plugin !== 'core').map((d) => d.id);
    expect(plugin[0]).toBe('dataview-inline-field');
  });

  it('reports how much plugin-flavoured content MindOS already understands', () => {
    const report = buildObsidianMigrationReport({ files, canvasPaths: [], config: null });
    // Everything here is a plugin dialect that is not yet interpreted.
    expect(report.summary.pluginOccurrences).toBe(4);
    expect(report.summary.pluginUnderstood).toBe(0);
  });

  it('caps examples at three paths', () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ path: `N${i}.md`, content: 'k:: v' }));
    const report = buildObsidianMigrationReport({ files: many, canvasPaths: [], config: null });
    expect(report.dialects[0]?.examples).toHaveLength(3);
  });

  describe('plugin inventory', () => {
    const config = {
      plugins: [
        { id: 'dataview', name: 'Dataview', version: '0.5.70' },
        { id: 'table-editor-obsidian', name: 'Advanced Tables', version: '0.23.2' },
        { id: 'some-unknown-plugin', name: 'Mystery', version: '1.0.0' },
      ],
      enabledIds: ['dataview', 'some-unknown-plugin'],
    };

    it('marks the vault as an Obsidian vault when a config is present', () => {
      expect(buildObsidianMigrationReport({ files, canvasPaths: [], config }).vault.isObsidianVault).toBe(true);
      expect(buildObsidianMigrationReport({ files, canvasPaths: [], config: null }).vault.isObsidianVault).toBe(false);
    });

    it('routes known plugins to a mode and keeps unknown ones honest', () => {
      const plugins = buildObsidianMigrationReport({ files, canvasPaths: [], config }).plugins;
      expect(plugins.find((p) => p.id === 'dataview')).toMatchObject({ mode: 'native', enabled: true });
      expect(plugins.find((p) => p.id === 'table-editor-obsidian')).toMatchObject({ mode: 'obsidian', status: 'obsidian-only', enabled: false });
      expect(plugins.find((p) => p.id === 'some-unknown-plugin')).toMatchObject({ mode: 'unknown', status: 'unknown' });
    });

    it('links a plugin to the dialects it left in this vault', () => {
      const dv = buildObsidianMigrationReport({ files, canvasPaths: [], config }).plugins.find((p) => p.id === 'dataview');
      expect(dv?.usedDialects.sort()).toEqual(['dataview-inline-field', 'dataview-query']);
    });

    it('lists enabled plugins before disabled ones', () => {
      const ids = buildObsidianMigrationReport({ files, canvasPaths: [], config }).plugins.map((p) => p.id);
      expect(ids.indexOf('table-editor-obsidian')).toBe(2);
    });

    it('surfaces a dialect whose plugin is not installed', () => {
      // A vault copied without .obsidian still carries plugin syntax.
      const report = buildObsidianMigrationReport({ files, canvasPaths: [], config: null });
      expect(report.dialects.find((d) => d.id === 'tasks-metadata')).toMatchObject({ plugin: 'obsidian-tasks-plugin' });
    });
  });

  it('handles an empty vault', () => {
    const report = buildObsidianMigrationReport({ files: [], canvasPaths: [], config: null });
    expect(report).toMatchObject({ dialects: [], plugins: [], summary: { pluginOccurrences: 0, pluginUnderstood: 0 } });
    expect(report.vault.notes).toBe(0);
  });
});
