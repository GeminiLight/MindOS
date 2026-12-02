import { describe, expect, it } from 'vitest';
import { remark } from 'remark';
import remarkGfm from 'remark-gfm';
import type { Root } from 'mdast';
import {
  OBSIDIAN_BLOCK_ID,
  OBSIDIAN_CALLOUT_MARKER,
  OBSIDIAN_TAG,
  OBSIDIAN_WIKILINK,
  remarkObsidianEditorSyntax,
} from '@/lib/editor/obsidian-mdast';

type AnyNode = { type: string; value?: string; children?: AnyNode[]; [key: string]: unknown };

const processor = () => remark().use(remarkGfm).use(remarkObsidianEditorSyntax);

function tree(markdown: string): AnyNode {
  const p = processor();
  return p.runSync(p.parse(markdown), markdown) as unknown as AnyNode;
}

function roundTrip(markdown: string): string {
  return String(processor().processSync(markdown)).replace(/\n$/, '');
}

function collect(node: AnyNode, type: string, out: AnyNode[] = []): AnyNode[] {
  if (node.type === type) out.push(node);
  for (const child of node.children ?? []) collect(child, type, out);
  return out;
}

describe('remarkObsidianEditorSyntax', () => {
  describe('parsing into dedicated nodes', () => {
    it('turns wiki links and embeds into wiki link nodes with their parts', () => {
      const links = collect(tree('See [[Target#Heading|shown]] and ![[pic.png]].'), OBSIDIAN_WIKILINK);
      expect(links).toHaveLength(2);
      expect(links[0]).toMatchObject({
        value: '[[Target#Heading|shown]]', target: 'Target', alias: 'shown',
        subpathType: 'heading', subpathValue: 'Heading', embed: false,
      });
      expect(links[1]).toMatchObject({ value: '![[pic.png]]', target: 'pic.png', embed: true });
    });

    it('turns inline tags into tag nodes', () => {
      const tags = collect(tree('#project at start and #work/alpha later'), OBSIDIAN_TAG);
      expect(tags.map((t) => t.tag)).toEqual(['project', 'work/alpha']);
    });

    it('turns a callout marker into a marker node and keeps the title as text', () => {
      const t = tree('> [!warning]- Careful\n> body');
      const [marker] = collect(t, OBSIDIAN_CALLOUT_MARKER);
      expect(marker).toMatchObject({ value: '[!warning]-', calloutType: 'warning', fold: '-' });
    });

    it('turns a trailing block id into a block id node', () => {
      const [id] = collect(tree('A paragraph ^block-1'), OBSIDIAN_BLOCK_ID);
      expect(id).toMatchObject({ value: '^block-1', blockId: 'block-1' });
    });

    it('does not create nodes inside code', () => {
      const t = tree('`[[x]] #tag`\n\n```\n[[y]] #z\n```');
      expect(collect(t, OBSIDIAN_WIKILINK)).toHaveLength(0);
      expect(collect(t, OBSIDIAN_TAG)).toHaveLength(0);
    });

    it('does not create nodes inside a markdown link label', () => {
      expect(collect(tree('[see #tag](https://x.y)'), OBSIDIAN_TAG)).toHaveLength(0);
    });

    it('does not treat a purely numeric hash as a tag', () => {
      expect(collect(tree('issue #1 and #2024'), OBSIDIAN_TAG)).toHaveLength(0);
    });
  });

  describe('round trip writes the source back verbatim', () => {
    const cases: Array<[string, string]> = [
      ['wiki link', 'See [[Target]] here.'],
      ['alias, heading and block subpaths', '[[A|b]] [[A#H]] [[A#^x]]'],
      ['embeds', '![[Other note]] and ![[pic.png]]'],
      ['link names with markdown characters', '[[my_daily_note]] and [[a*b (draft)]]'],
      ['tag at line start', '#project text'],
      ['nested and unicode tags', 'a #work/alpha and #中文标签'],
      ['callout', '> [!note] Title\n> body'],
      ['folded callout without title', '> [!tip]-\n> body'],
      ['link inside a callout', '> [!tip] See [[Target]]'],
      ['block id', 'A paragraph ^block-1'],
      ['block id after a link', 'See [[Target]] ^bid'],
      ['heading with tag and link', '## Plan #project [[Target]]'],
      ['plain markdown is untouched', 'Some *emphasis* and a [link](https://x.y).'],
    ];
    for (const [name, markdown] of cases) {
      it(name, () => expect(roundTrip(markdown)).toBe(markdown));
    }
  });

  describe('intentional escapes stay escaped', () => {
    it('keeps an escaped wiki link as literal text', () => {
      const source = 'Literal \\[\\[not a link]] here.';
      expect(collect(tree(source), OBSIDIAN_WIKILINK)).toHaveLength(0);
      expect(roundTrip(source)).toBe(source);
    });

    it('keeps an escaped tag as literal text', () => {
      const source = '\\#notatag text';
      expect(collect(tree(source), OBSIDIAN_TAG)).toHaveLength(0);
      expect(roundTrip(source)).toBe(source);
    });

    it('converts the unescaped link but not the escaped one in the same text', () => {
      const source = 'Keep \\[\\[literal]] but link [[Target]]';
      const links = collect(tree(source), OBSIDIAN_WIKILINK);
      expect(links.map((l) => l.target)).toEqual(['Target']);
      expect(roundTrip(source)).toBe(source);
    });

    it('keeps an escaped callout marker as literal text', () => {
      const source = '> \\[!note] Title';
      expect(collect(tree(source), OBSIDIAN_CALLOUT_MARKER)).toHaveLength(0);
    });

    it('keeps an escaped block id as literal text', () => {
      expect(collect(tree('para \\^bid'), OBSIDIAN_BLOCK_ID)).toHaveLength(0);
    });
  });

  describe('error paths', () => {
    it('handles empty input', () => {
      expect(roundTrip('')).toBe('');
    });

    it('does not throw on odd input', () => {
      for (const odd of ['[[', ']]', '[[]]', '#', '> [!', '^', '![[', '\\']) {
        expect(() => roundTrip(odd)).not.toThrow();
      }
    });

    it('leaves an empty link as text', () => {
      expect(collect(tree('[[]]'), OBSIDIAN_WIKILINK)).toHaveLength(0);
    });

    it('works without position information', () => {
      // Milkdown parses with positions, but the transform must not depend on it.
      const root = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value: 'See [[A]] #t' }] }] } as unknown as Root;
      remarkObsidianEditorSyntax()(root, { value: '' } as never);
      expect(collect(root as unknown as AnyNode, OBSIDIAN_WIKILINK)).toHaveLength(1);
      expect(collect(root as unknown as AnyNode, OBSIDIAN_TAG)).toHaveLength(1);
    });
  });
});
