// @vitest-environment jsdom
/**
 * Real editor, real save pipeline: a small edit must produce a small diff.
 *
 * Each case opens a typical Obsidian note in the shipped Crepe configuration,
 * performs one user action through ProseMirror transactions, runs the exact
 * save pipeline `WysiwygEditor` uses, and checks which lines changed on disk.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { editorViewCtx } from '@milkdown/kit/core';
import type { Crepe } from '@milkdown/crepe';
import type { EditorView } from '@milkdown/kit/prose/view';
import { createMindosCrepe } from '@/lib/editor/create-crepe';
import { editorMarkdownForSave } from '@/lib/editor/save-pipeline';

const NOTE = [
  '# Project Alpha',
  'Kickoff notes from the planning session.',
  '## Goals',
  '- Ship the importer by **Friday**',
  '- Keep _scope_ small',
  '  - nested item',
  '- [ ] write spec 📅 2026-11-20',
  '- [x] align with design ✅ 2026-11-01',
  '',
  '## Notes',
  'See [[Beta]] and [[Projects/Gamma|gamma]]. #project/alpha',
  '',
  '> [!note] Context',
  '> Started in Q4.',
  '',
  '| Owner | Due |',
  '|:------|----:|',
  '| me    | Fri |',
  '',
  'Final paragraph ^final',
  '',
].join('\n');

const live: Array<{ crepe: Crepe; root: HTMLElement }> = [];

afterEach(async () => {
  // Crepe's list-item view dispatches from a deferred callback; let it settle.
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const { crepe, root } of live.splice(0)) {
    await crepe.destroy();
    root.remove();
  }
});

async function open(markdown: string): Promise<{ crepe: Crepe; view: EditorView }> {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const crepe = createMindosCrepe(root, markdown);
  await crepe.create();
  live.push({ crepe, root });
  return { crepe, view: crepe.editor.ctx.get(editorViewCtx) };
}

/** Position just before the end of the first textblock whose text starts with `prefix`. */
function endOf(view: EditorView, prefix: string): number {
  let pos = -1;
  view.state.doc.descendants((node, p) => {
    if (pos < 0 && node.isTextblock && node.textContent.startsWith(prefix)) pos = p + node.nodeSize - 1;
    return pos < 0;
  });
  if (pos < 0) throw new Error(`no block starting with ${prefix}`);
  return pos;
}

function changed(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const out: string[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) if (a[i] !== b[i]) out.push(b[i] ?? '<removed>');
  return out;
}

describe('a small edit is a small diff', () => {
  it('editing one word changes one line', async () => {
    const { crepe, view } = await open(NOTE);
    view.dispatch(view.state.tr.insertText(' Today.', endOf(view, 'Kickoff')));
    const saved = editorMarkdownForSave(crepe.getMarkdown(), NOTE);
    expect(changed(NOTE, saved)).toEqual(['Kickoff notes from the planning session. Today.']);
  });

  it('checking a task changes only that task', async () => {
    const { crepe, view } = await open(NOTE);
    let pos = -1;
    view.state.doc.descendants((node, p) => {
      if (pos < 0 && node.type.name === 'list_item' && node.attrs.checked === false) pos = p;
      return pos < 0;
    });
    const item = view.state.doc.nodeAt(pos)!;
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...item.attrs, checked: true }));
    const saved = editorMarkdownForSave(crepe.getMarkdown(), NOTE);
    expect(changed(NOTE, saved)).toEqual(['- [x] write spec 📅 2026-11-20']);
  });

  it('editing a list item keeps the - bullets of every other item', async () => {
    const { crepe, view } = await open(NOTE);
    view.dispatch(view.state.tr.insertText(' now', endOf(view, 'Keep')));
    const saved = editorMarkdownForSave(crepe.getMarkdown(), NOTE);
    expect(changed(NOTE, saved)).toEqual(['- Keep _scope_ small now']);
  });

  it('editing the table body keeps the delimiter row', async () => {
    const { crepe, view } = await open(NOTE);
    view.dispatch(view.state.tr.insertText('day', endOf(view, 'Fri')));
    const saved = editorMarkdownForSave(crepe.getMarkdown(), NOTE);
    expect(saved).toContain('|:------|----:|');
    expect(saved).toContain('Friday');
    expect(saved.split('\n').filter((line, i) => line !== NOTE.split('\n')[i])).toHaveLength(1);
  });

  it('opening and saving without edits writes the note back unchanged', async () => {
    const { crepe } = await open(NOTE);
    expect(editorMarkdownForSave(crepe.getMarkdown(), NOTE)).toBe(NOTE);
  });

  it('Obsidian syntax, block ids and callouts survive an edit elsewhere', async () => {
    const { crepe, view } = await open(NOTE);
    view.dispatch(view.state.tr.insertText('!', endOf(view, 'Final paragraph')));
    const saved = editorMarkdownForSave(crepe.getMarkdown(), NOTE);
    for (const line of ['See [[Beta]] and [[Projects/Gamma|gamma]]. #project/alpha', '> [!note] Context', '- [ ] write spec 📅 2026-11-20']) {
      expect(saved).toContain(line);
    }
    expect(saved).toContain('^final');
  });
});
