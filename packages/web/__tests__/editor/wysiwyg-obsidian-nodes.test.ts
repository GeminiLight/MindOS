// @vitest-environment jsdom
/**
 * The WYSIWYG editor understands Obsidian syntax natively.
 *
 * Built through `createMindosCrepe` — the same factory the app uses — so this
 * tests the shipped configuration. The round trip deliberately does NOT apply
 * `restoreObsidianSyntax`: syntax the editor parses as nodes must come back
 * verbatim on its own. The restore step remains only as a safety net for text
 * typed in shapes the input rules do not catch.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { editorViewCtx } from '@milkdown/kit/core';
import type { Crepe } from '@milkdown/crepe';
import { createMindosCrepe } from '@/lib/editor/create-crepe';
import { setEditorVaultIndex } from '@/lib/editor/vault-index-store';

const live: Array<{ crepe: Crepe; root: HTMLElement }> = [];

async function open(markdown: string): Promise<{ crepe: Crepe; root: HTMLElement }> {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const crepe = createMindosCrepe(root, markdown);
  await crepe.create();
  const entry = { crepe, root };
  live.push(entry);
  return entry;
}

afterEach(async () => {
  setEditorVaultIndex(null);
  // Crepe's list-item view dispatches from a deferred callback; let it settle.
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const { crepe, root } of live.splice(0)) {
    await crepe.destroy();
    root.remove();
  }
});

/** Simulate typing, so input rules run exactly as they do for a user. */
function type(crepe: Crepe, text: string): void {
  const view = crepe.editor.ctx.get(editorViewCtx);
  for (const ch of text) {
    const { from, to } = view.state.selection;
    const handled = view.someProp('handleTextInput', (f) => f(view, from, to, ch));
    if (!handled) view.dispatch(view.state.tr.insertText(ch, from, to));
  }
}

function placeCursorAtEnd(crepe: Crepe): void {
  const view = crepe.editor.ctx.get(editorViewCtx);
  const end = view.state.doc.content.size - 1;
  const sel = view.state.selection.constructor as unknown as { near: (pos: unknown) => unknown };
  view.dispatch(view.state.tr.setSelection(sel.near(view.state.doc.resolve(end)) as never));
}

const index = (...paths: string[]) => {
  const files = new Set(paths);
  const basenames = new Map<string, string[]>();
  for (const p of paths) {
    const base = p.split('/').pop()!.toLowerCase();
    basenames.set(base, [...(basenames.get(base) ?? []), p]);
  }
  return { files, basenames };
};

describe('round trip writes Obsidian syntax back verbatim, without any repair step', () => {
  const CASES: Array<[string, string]> = [
    ['wiki link', 'See [[Target]] here.'],
    ['alias, heading and block subpaths', 'See [[A|b]] [[A#H]] [[A#^x]] here.'],
    ['embeds', '![[Other note]] and ![[pic.png]]'],
    ['link names with markdown characters', 'See [[my_daily_note]] and [[a*b (draft)]] here.'],
    ['tag at line start', '#project text'],
    ['nested and unicode tags', 'Topic #work/alpha and #中文标签 here.'],
    ['callout', '> [!note] Title\n> body'],
    ['callout with link in title', '> [!tip] See [[Target]]'],
    ['block id', 'A paragraph ^block-1'],
    ['heading with tag and link', '## Plan #project [[Target]]'],
    ['intentional escape stays escaped', 'Literal \\[\\[not a link]] here.'],
  ];
  for (const [name, markdown] of CASES) {
    it(name, async () => {
      const { crepe } = await open(markdown);
      expect(crepe.getMarkdown().trim()).toBe(markdown);
    });
  }
});

describe('renders Obsidian syntax in the editor', () => {
  it('shows a wiki link as a link, labelled by its alias', async () => {
    const { root } = await open('See [[Target|shown]] here.');
    const link = root.querySelector('a.editor-wikilink');
    expect(link?.textContent).toBe('shown');
    expect(link?.getAttribute('data-wikilink')).toBe('Target');
  });

  it('navigates to where the note actually lives once the vault index is known', async () => {
    const { root } = await open('See [[Target#Heading]] here.');
    setEditorVaultIndex(index('Deep/Target.md'));
    expect(root.querySelector('a.editor-wikilink')?.getAttribute('href')).toBe('/view/Deep/Target.md#Heading');
  });

  it('marks a link to a missing note', async () => {
    const { root } = await open('See [[Nowhere]] here.');
    expect(root.querySelector('a.editor-wikilink')?.hasAttribute('data-wikilink-unresolved')).toBe(false);
    setEditorVaultIndex(index('Other.md'));
    expect(root.querySelector('a.editor-wikilink')?.getAttribute('data-wikilink-unresolved')).toBe('true');
  });

  it('renders an image embed as an image resolved from the vault', async () => {
    setEditorVaultIndex(index('assets/pic.png'));
    const { root } = await open('![[pic.png]]');
    expect(root.querySelector('img.editor-wikilink-image')?.getAttribute('src'))
      .toBe(`/api/file/raw?path=${encodeURIComponent('assets/pic.png')}`);
  });

  it('renders tags as chips', async () => {
    const { root } = await open('Topic #project here.');
    const chip = root.querySelector('.editor-tag');
    expect(chip?.getAttribute('data-tag')).toBe('project');
    expect(chip?.textContent).toBe('#project');
  });

  it('renders a callout header from its marker', async () => {
    const { root } = await open('> [!warning]- Careful\n> body');
    const marker = root.querySelector('.editor-callout-marker');
    expect(marker?.getAttribute('data-callout')).toBe('warning');
    expect(marker?.textContent).toBe('Warning ▸');
    expect(root.querySelector('blockquote')?.textContent).toContain('Careful');
  });

  it('decorates the callout title up to the first line break, without changing the note', async () => {
    const source = '> [!note] Context here\n> Started in Q4, see [[Beta]].';
    const { crepe, root } = await open(source);
    const titles = [...root.querySelectorAll('blockquote .editor-callout-title')].map((el) => el.textContent).join('');
    expect(titles.trim()).toBe('Context here');
    expect(root.querySelector('blockquote')?.textContent).toContain('Started in Q4');
    expect(crepe.getMarkdown().trim()).toBe(source);
  });

  it('decorates a single-line callout title', async () => {
    const { root } = await open('> [!tip] Only a title');
    expect(root.querySelector('.editor-callout-title')?.textContent?.trim()).toBe('Only a title');
  });

  it('does not decorate an ordinary blockquote', async () => {
    const { root } = await open('> just a quote\n> second line');
    expect(root.querySelector('.editor-callout-title')).toBeNull();
  });

  it('renders a block id dimmed and anchored', async () => {
    const { root } = await open('A paragraph ^block-1');
    const id = root.querySelector('.editor-block-id');
    expect(id?.textContent).toBe('^block-1');
    expect(id?.id).toBe('block-block-1');
  });

  it('does not render syntax inside code', async () => {
    const { root } = await open('`[[Target]] #tag`');
    expect(root.querySelector('a.editor-wikilink')).toBeNull();
    expect(root.querySelector('.editor-tag')).toBeNull();
  });

  it('renders link text as text, never as markup', async () => {
    // `<tag>` inside [[...]] is parsed as HTML by remark before it can become a
    // link, so the realistic risk is characters that matter in markup.
    const { crepe, root } = await open('See [[R&D "plan" \'v2\' & a/b]] here.');
    const link = root.querySelector('a.editor-wikilink');
    expect(link?.textContent).toBe('R&D "plan" \'v2\' & a/b');
    expect(link?.children).toHaveLength(0);
    expect(crepe.getMarkdown().trim()).toBe('See [[R&D "plan" \'v2\' & a/b]] here.');
  });
});

describe('typing Obsidian syntax', () => {
  it('turns a typed [[link]] into a link that saves verbatim', async () => {
    const { crepe, root } = await open('Start');
    placeCursorAtEnd(crepe);
    type(crepe, ' [[Target]]');
    expect(root.querySelector('a.editor-wikilink')?.getAttribute('data-wikilink')).toBe('Target');
    expect(crepe.getMarkdown().trim()).toBe('Start [[Target]]');
  });

  it('turns a typed #tag followed by a space into a tag', async () => {
    const { crepe, root } = await open('Start');
    placeCursorAtEnd(crepe);
    type(crepe, ' #project ');
    expect(root.querySelector('.editor-tag')?.getAttribute('data-tag')).toBe('project');
    expect(crepe.getMarkdown().trim()).toBe('Start #project');
  });

  it('leaves a typed number sign alone', async () => {
    const { crepe, root } = await open('Start');
    placeCursorAtEnd(crepe);
    type(crepe, ' #1 ');
    expect(root.querySelector('.editor-tag')).toBeNull();
  });

  it('keeps editing elsewhere from touching existing syntax', async () => {
    const { crepe } = await open('# Title\n\nSee [[Target]] and #project.\n\n> [!note] Keep\n> body');
    placeCursorAtEnd(crepe);
    type(crepe, ' more');
    const out = crepe.getMarkdown();
    expect(out).toContain('[[Target]]');
    expect(out).toContain('#project');
    expect(out).toContain('> [!note] Keep');
    expect(out).not.toContain('\\[');
    expect(out).not.toContain('\\#');
  });
});
