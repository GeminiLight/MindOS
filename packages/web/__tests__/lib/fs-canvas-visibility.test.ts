import { describe, expect, it } from 'vitest';
import { MINDOS_ALLOWED_FILE_EXTENSIONS } from '@geminilight/mindos/server';
import { getFileTree, invalidateCache } from '@/lib/fs';
import type { FileNode } from '@/lib/types';
import { seedFile } from '../setup';

function flatten(nodes: FileNode[]): string[] {
  const out: string[] = [];
  const walk = (list: FileNode[]) => {
    for (const node of list) {
      if (node.type === 'file') out.push(node.path);
      if (node.children) walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

const CANVAS = JSON.stringify({ nodes: [{ id: 'n', type: 'text', text: 'hi', x: 0, y: 0, width: 10, height: 10 }], edges: [] });

describe('Obsidian canvas files are visible in the file tree', () => {
  // Regression: `.canvas` was missing from every extension allowlist, so the
  // canvas renderer existed but no canvas could be reached from the sidebar.
  it('lists a .canvas file at the root', () => {
    seedFile('Board.canvas', CANVAS);
    invalidateCache();
    expect(flatten(getFileTree())).toContain('Board.canvas');
  });

  it('lists a .canvas file inside a folder', () => {
    seedFile('Boards/Plan.canvas', CANVAS);
    invalidateCache();
    expect(flatten(getFileTree())).toContain('Boards/Plan.canvas');
  });

  it('still hides extensions that are not allowlisted', () => {
    seedFile('notes.unknownext', 'x');
    invalidateCache();
    expect(flatten(getFileTree())).not.toContain('notes.unknownext');
  });

  it('allowlists .canvas in the shared product-server list', () => {
    expect(MINDOS_ALLOWED_FILE_EXTENSIONS.has('.canvas')).toBe(true);
  });
});
