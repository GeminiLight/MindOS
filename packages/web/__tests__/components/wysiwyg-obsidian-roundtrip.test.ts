// @vitest-environment jsdom
/**
 * Does the WYSIWYG editor preserve Obsidian syntax on save?
 *
 * The default note view is the Milkdown/Crepe editor, and any edit
 * re-serialises the whole document. If serialisation rewrites `[[links]]`,
 * `#tags`, callouts or block ids, editing one sentence in MindOS silently
 * breaks the note for Obsidian — on the very vault the user is migrating.
 * This runs the full save pipeline WysiwygEditor uses: the shared Crepe
 * factory (with the Obsidian syntax nodes) and then the restore safety net.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createMindosCrepe } from '@/lib/editor/create-crepe';
import { restoreObsidianSyntax } from '@/lib/markdown/preserve-obsidian-syntax';

// Crepe's list-item block view dispatches from a deferred callback; destroying
// before it runs makes that dispatch hit a torn-down editor ("Context
// editorState not found"). Let pending callbacks settle, then tear down.
const live: Array<{ destroy: () => Promise<unknown>; root: HTMLElement }> = [];

afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const entry of live.splice(0)) {
    await entry.destroy();
    entry.root.remove();
  }
});

async function roundTrip(markdown: string): Promise<string> {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const crepe = createMindosCrepe(root, markdown);
  await crepe.create();
  live.push({ destroy: () => crepe.destroy(), root });
  return restoreObsidianSyntax(crepe.getMarkdown(), markdown);
}

const CASES: Array<[string, string]> = [
  ['wiki link', 'See [[Target]] here.'],
  ['wiki link with alias', 'See [[Target|shown]] here.'],
  ['wiki link with heading', 'See [[Target#Heading]] here.'],
  ['block reference', 'See [[Target#^abc]] here.'],
  ['embed', '![[Other note]]'],
  ['image embed', '![[diagram.png]]'],
  ['inline tag', 'Topic #project/alpha here.'],
  ['callout', '> [!note] Title\n> body'],
  ['tag at line start', '#project text'],
  ['tag in a list item', '* #project text'],
  ['link with underscores', 'See [[my_daily_note]] here.'],
  ['link with asterisk and parentheses', 'See [[a*b (draft)]] here.'],
  ['several links on one line', '[[A]] and [[B|b]] and ![[C#^x]]'],
  ['link inside a callout', '> [!tip] See [[Target]]'],
  ['block id', 'A paragraph ^block-1'],
  ['dataview inline field', 'status:: active'],
  ['tasks metadata', '* [ ] ship 📅 2026-11-20'],
  ['templater', 'Date: <% tp.date.now() %>'],
];

// Crepe writes '*' list bullets; that is a style choice, not data loss, so the
// list cases are written in its style and only the Obsidian syntax is checked.
describe('WYSIWYG round trip preserves Obsidian syntax', () => {
  for (const [name, markdown] of CASES) {
    it(name, async () => {
      const out = (await roundTrip(markdown)).trim();
      expect(out).toBe(markdown);
    });
  }
});

describe('WYSIWYG round trip keeps intentional escapes', () => {
  it('leaves an escaped literal [[ alone when the source escaped it', async () => {
    const source = 'Literal \\[\\[not a link]] here.';
    expect((await roundTrip(source)).trim()).toBe(source);
  });

  it('leaves an escaped literal # alone when the source escaped it', async () => {
    const source = '\\#notatag text';
    expect((await roundTrip(source)).trim()).toBe(source);
  });

  it('does not touch code', async () => {
    const source = '```md\n[[Target]] #tag\n```';
    expect((await roundTrip(source)).trim()).toBe(source);
  });
});
