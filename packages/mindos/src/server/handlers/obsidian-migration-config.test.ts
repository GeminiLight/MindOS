import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readObsidianConfigFromMindRoot } from './obsidian-migration.js';

describe('readObsidianConfigFromMindRoot', () => {
  let root: string;

  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'mindos-obsidian-config-')); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  const plugin = (dir: string, manifest: unknown) => {
    mkdirSync(join(root, '.obsidian/plugins', dir), { recursive: true });
    writeFileSync(join(root, '.obsidian/plugins', dir, 'manifest.json'),
      typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  };

  it('returns null for a vault without .obsidian', () => {
    expect(readObsidianConfigFromMindRoot(root)).toBeNull();
  });

  it('reads manifests and the enabled list', () => {
    plugin('dataview', { id: 'dataview', name: 'Dataview', version: '0.5.70' });
    plugin('table-editor-obsidian', { id: 'table-editor-obsidian', name: 'Advanced Tables' });
    writeFileSync(join(root, '.obsidian/community-plugins.json'), JSON.stringify(['dataview']));
    const config = readObsidianConfigFromMindRoot(root)!;
    expect(config.enabledIds).toEqual(['dataview']);
    expect(config.plugins.map((p) => p.id).sort()).toEqual(['dataview', 'table-editor-obsidian']);
    expect(config.plugins.find((p) => p.id === 'dataview')).toMatchObject({ name: 'Dataview', version: '0.5.70' });
  });

  it('treats a .obsidian directory with no plugins as an Obsidian vault', () => {
    mkdirSync(join(root, '.obsidian'));
    expect(readObsidianConfigFromMindRoot(root)).toEqual({ plugins: [], enabledIds: [] });
  });

  it('ignores malformed or id-less manifests', () => {
    plugin('broken', '{ not json');
    plugin('no-id', { name: 'Nameless' });
    plugin('good', { id: 'good', name: 'Good' });
    expect(readObsidianConfigFromMindRoot(root)!.plugins.map((p) => p.id)).toEqual(['good']);
  });

  it('falls back to the id when a manifest has no name', () => {
    plugin('bare', { id: 'bare' });
    expect(readObsidianConfigFromMindRoot(root)!.plugins[0]).toMatchObject({ id: 'bare', name: 'bare' });
  });

  it('skips a symlinked plugin directory', () => {
    const outside = mkdtempSync(join(tmpdir(), 'mindos-outside-'));
    try {
      writeFileSync(join(outside, 'manifest.json'), JSON.stringify({ id: 'escape', name: 'Escape' }));
      mkdirSync(join(root, '.obsidian/plugins'), { recursive: true });
      symlinkSync(outside, join(root, '.obsidian/plugins/escape'));
      expect(readObsidianConfigFromMindRoot(root)!.plugins).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('ignores a non-array enabled list', () => {
    mkdirSync(join(root, '.obsidian'));
    writeFileSync(join(root, '.obsidian/community-plugins.json'), '{"dataview": true}');
    expect(readObsidianConfigFromMindRoot(root)!.enabledIds).toEqual([]);
  });

  it('ignores an oversized manifest', () => {
    plugin('huge', JSON.stringify({ id: 'huge', name: 'x'.repeat(200 * 1024) }));
    expect(readObsidianConfigFromMindRoot(root)!.plugins).toEqual([]);
  });
});
