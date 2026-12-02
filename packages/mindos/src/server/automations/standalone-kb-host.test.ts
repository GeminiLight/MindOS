import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listTrash, restoreFromTrash } from '../trash.js';
import { createStandaloneAutomationKbHost } from './standalone-kb-host.js';

/**
 * Unattended automations edit the knowledge base through this host. Its edits
 * must match what the file route and the Web agent tools do, and what it
 * deletes must be restorable from the Trash page.
 */

const parents: string[] = [];
afterEach(() => { for (const dir of parents.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function host(files: Record<string, string>) {
  const parent = mkdtempSync(join(tmpdir(), 'mindos-automation-host-'));
  parents.push(parent);
  const mindRoot = join(parent, 'mind');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(mindRoot, path)), { recursive: true });
    writeFileSync(join(mindRoot, path), content);
  }
  mkdirSync(mindRoot, { recursive: true });
  const read = (path: string) => readFileSync(join(mindRoot, path), 'utf-8');
  return { mindRoot, read, files: createStandaloneAutomationKbHost({ mindRoot, settings: {} }).files };
}

describe('standalone automation KB host', () => {
  it('moves deleted files to the shared trash, where they can be listed and restored', () => {
    const { mindRoot, read, files } = host({ 'Notes/a.md': 'keep me' });

    const { id } = files.moveToTrashFile('Notes/a.md');

    expect(listTrash(mindRoot).map((item) => item.id)).toEqual([id]);
    restoreFromTrash(mindRoot, id);
    expect(read('Notes/a.md')).toBe('keep me');
  });

  it('replaces a section the same way the file route does, keeping the next heading', () => {
    const { read, files } = host({ 'doc.md': '# T\n\n## A\nold\n\n## B\nb' });
    files.updateSection('doc.md', 'A', 'new');
    expect(read('doc.md')).toBe('# T\n\n## A\n\nnew\n\n## B\nb');
  });

  it('inserts under a heading past its blank lines, and edits a line range', () => {
    const { read, files } = host({ 'doc.md': '# T\n\nbody\nlast' });
    files.insertAfterHeading('doc.md', '# T', 'added');
    expect(read('doc.md')).toBe('# T\n\n\nadded\nbody\nlast');
    files.updateLines('', 'doc.md', 4, 5, ['X']);
    expect(read('doc.md')).toBe('# T\n\n\nadded\nX');
  });

  it('reports a missing heading or a bad range instead of writing', () => {
    const { read, files } = host({ 'doc.md': '# T' });
    expect(() => files.updateSection('doc.md', 'Nope', 'x')).toThrow(/Heading not found/);
    expect(() => files.updateLines('', 'doc.md', 3, 3, ['x'])).toThrow(/Invalid line index/);
    expect(read('doc.md')).toBe('# T');
  });

  it('appends CSV rows one per line, with no blank lines between them', () => {
    const { read, files } = host({ 'log.csv': 'a,b\n' });
    files.appendCsvRow('log.csv', ['1', 'x,y']);
    files.appendCsvRow('log.csv', ['2', 'z']);
    expect(read('log.csv')).toBe('a,b\n1,"x,y"\n2,z\n');
  });
});

describe('standalone automation KB host backlinks', () => {
  it('finds resolved links the same way the backlinks panel does, one entry per source', () => {
    const { files } = host({ 'Notes/target.md': '# T', 'a.md': 'x\nsee [[target]]\nand [[target]]', 'b.md': '[[elsewhere]]' });
    expect(files.findBacklinks('Notes/target.md')).toEqual([{ source: 'a.md', line: 2, context: 'see [[target]]' }]);
  });
});
