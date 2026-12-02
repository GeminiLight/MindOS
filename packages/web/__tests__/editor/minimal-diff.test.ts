import { describe, expect, it } from 'vitest';
import { reconcileMarkdown, sameMarkdownStructure } from '@/lib/editor/minimal-diff';

/** Lines that differ between two documents, as a quick churn measure. */
function changedLines(a: string, b: string): number {
  const x = a.split('\n');
  const y = b.split('\n');
  const n = Math.max(x.length, y.length);
  let changed = 0;
  for (let i = 0; i < n; i += 1) if (x[i] !== y[i]) changed += 1;
  return changed;
}

describe('reconcileMarkdown', () => {
  describe('unchanged blocks keep their original source', () => {
    it('returns the original verbatim when nothing changed semantically', () => {
      const original = '# Title\nKickoff notes.\n- a\n- b\n';
      const serialized = '# Title\n\nKickoff notes.\n\n* a\n\n* b\n';
      expect(reconcileMarkdown(original, serialized)).toBe(original);
    });

    it('rewrites only the paragraph that was edited', () => {
      const original = '# Title\nKickoff notes.\n## Goals\n- a\n- b\n';
      const serialized = '# Title\n\nKickoff notes. Today.\n\n## Goals\n\n* a\n\n* b\n';
      expect(reconcileMarkdown(original, serialized)).toBe('# Title\nKickoff notes. Today.\n## Goals\n- a\n- b\n');
    });

    it('keeps table delimiter formatting when the table is untouched', () => {
      const original = 'Intro\n\n| A | B |\n|:--|--:|\n| 1 | 2 |\n\nOutro';
      const serialized = 'Intro edited\n\n| A | B |\n| :- | -: |\n| 1 | 2 |\n\nOutro\n';
      expect(reconcileMarkdown(original, serialized)).toBe('Intro edited\n\n| A | B |\n|:--|--:|\n| 1 | 2 |\n\nOutro');
    });

    it('keeps emphasis, rule and fence styles when untouched', () => {
      const original = 'A _b_ __c__\n\n***\n\n~~~js\nx\n~~~\n\nEdit me';
      const serialized = 'A *b* **c**\n\n---\n\n```js\nx\n```\n\nEdit me now\n';
      expect(reconcileMarkdown(original, serialized)).toBe('A _b_ __c__\n\n***\n\n~~~js\nx\n~~~\n\nEdit me now');
    });

    it('keeps Obsidian syntax and block ids in untouched blocks', () => {
      const original = 'See [[Beta]] #tag\n\n> [!note] Hi\n> body\n\nFinal ^bid\n\nEdit';
      const serialized = 'See [[Beta]] #tag\n\n> [!note] Hi\n> body\n\nFinal ^bid\n\nEdited\n';
      expect(reconcileMarkdown(original, serialized)).toBe('See [[Beta]] #tag\n\n> [!note] Hi\n> body\n\nFinal ^bid\n\nEdited');
    });
  });

  describe('lists are reconciled item by item', () => {
    it('checking one task changes only that line', () => {
      const original = '- [ ] one\n- [ ] two\n- [ ] three\n';
      const serialized = '* [ ] one\n\n* [x] two\n\n* [ ] three\n';
      expect(reconcileMarkdown(original, serialized)).toBe('- [ ] one\n- [x] two\n- [ ] three\n');
    });

    it('keeps the original bullet for an edited item', () => {
      const original = '+ alpha\n+ beta\n';
      const serialized = '* alpha\n\n* beta edited\n';
      expect(reconcileMarkdown(original, serialized)).toBe('+ alpha\n+ beta edited\n');
    });

    it('adds a new item in the list style of its neighbours', () => {
      const original = '- a\n- b\n';
      const serialized = '* a\n\n* b\n\n* c\n';
      expect(reconcileMarkdown(original, serialized)).toBe('- a\n- b\n- c\n');
    });

    it('removes a deleted item without touching the rest', () => {
      const original = '- a\n- b\n- c\n';
      const serialized = '* a\n\n* c\n';
      expect(reconcileMarkdown(original, serialized)).toBe('- a\n- c\n');
    });

    it('keeps nested items of untouched list entries', () => {
      const original = '- parent\n  - child\n- other\n';
      const serialized = '* parent\n\n  * child\n\n* other edited\n';
      expect(reconcileMarkdown(original, serialized)).toBe('- parent\n  - child\n- other edited\n');
    });

    it('keeps ordered list numbering style', () => {
      const original = '1) one\n2) two\n';
      const serialized = '1. one\n2. two edited\n';
      expect(reconcileMarkdown(original, serialized)).toBe('1) one\n2) two edited\n');
    });

    it('keeps Tasks metadata on untouched items', () => {
      const original = '- [ ] spec 📅 2026-11-20\n- [ ] ship\n';
      const serialized = '* [ ] spec 📅 2026-11-20\n\n* [x] ship\n';
      expect(reconcileMarkdown(original, serialized)).toBe('- [ ] spec 📅 2026-11-20\n- [x] ship\n');
    });
  });

  describe('recursion into containers', () => {
    it('edits a nested item without restyling its parent or siblings', () => {
      const original = '- parent\n  - child one\n  - child two\n- other\n';
      const serialized = '* parent\n\n  * child one\n\n  * child two edited\n\n* other\n';
      expect(reconcileMarkdown(original, serialized)).toBe('- parent\n  - child one\n  - child two edited\n- other\n');
    });

    it('adds a nested item at the right indentation and style', () => {
      const original = '- parent\n  - child\n';
      const serialized = '* parent\n\n  * child\n\n  * new child\n';
      expect(reconcileMarkdown(original, serialized)).toBe('- parent\n  - child\n  - new child\n');
    });

    it('edits the parent text and keeps its nested list verbatim', () => {
      const original = '- parent\n    - deep child\n';
      const serialized = '* parent edited\n\n  * deep child\n';
      expect(reconcileMarkdown(original, serialized)).toBe('- parent edited\n    - deep child\n');
    });

    it('toggles a nested task checkbox only', () => {
      const original = '- group\n  - [ ] inner task\n';
      const serialized = '* group\n\n  * [x] inner task\n';
      expect(reconcileMarkdown(original, serialized)).toBe('- group\n  - [x] inner task\n');
    });

    it('rewrites only the changed table row', () => {
      const original = '| A | B |\n|:--|--:|\n| 1 | 2 |\n| 3 | 4 |\n';
      const serialized = '| A | B |\n| :- | -: |\n| 1 | 2 |\n| 3 | 40 |\n';
      const out = reconcileMarkdown(original, serialized);
      expect(out.split('\n').slice(0, 3)).toEqual(['| A | B |', '|:--|--:|', '| 1 | 2 |']);
      expect(out).toContain('40');
    });

    it('keeps a change inside a blockquote contained to that blockquote', () => {
      const original = '- a\n- b\n\n> quote\n\nEnd\n';
      const serialized = '* a\n\n* b\n\n> quote edited\n\nEnd\n';
      expect(reconcileMarkdown(original, serialized)).toBe('- a\n- b\n\n> quote edited\n\nEnd\n');
    });
  });

  describe('structural edits', () => {
    it('inserts a new paragraph between preserved blocks', () => {
      const original = '# T\n\nA\n\nB\n';
      const serialized = '# T\n\nA\n\nNew\n\nB\n';
      expect(reconcileMarkdown(original, serialized)).toBe('# T\n\nA\n\nNew\n\nB\n');
    });

    it('deletes a block cleanly', () => {
      const original = 'A\n\nB\n\nC\n';
      const serialized = 'A\n\nC\n';
      expect(reconcileMarkdown(original, serialized)).toBe('A\n\nC\n');
    });

    it('handles a block turned into a heading', () => {
      const original = 'Intro\n\nTitle\n\nBody\n';
      const serialized = 'Intro\n\n## Title\n\nBody\n';
      expect(reconcileMarkdown(original, serialized)).toBe('Intro\n\n## Title\n\nBody\n');
    });

    it('never lets a tight separator merge an inserted block into its neighbour', () => {
      // Original paragraphs are separated by a single newline inside one
      // paragraph; a naive join could glue an inserted line onto them.
      const original = '# T\nLine one\nLine two\n';
      const serialized = '# T\n\nLine one\nLine two\n\nInserted\n';
      const out = reconcileMarkdown(original, serialized);
      expect(out).toContain('Inserted');
      expect(out.endsWith('\n\nInserted\n') || out.endsWith('\n\nInserted')).toBe(true);
    });
  });

  describe('churn on a realistic Obsidian note', () => {
    const original = [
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
    // What the editor writes after a one-word edit (captured from real Crepe).
    const serialized = [
      '# Project Alpha', '', 'Kickoff notes from the planning session. Today.', '', '## Goals', '',
      '* Ship the importer by **Friday**', '', '* Keep _scope_ small', '', '  * nested item', '',
      '* [ ] write spec 📅 2026-11-20', '', '* [x] align with design ✅ 2026-11-01', '', '## Notes', '',
      'See [[Beta]] and [[Projects/Gamma|gamma]]. #project/alpha', '', '> [!note] Context', '> Started in Q4.', '',
      '| Owner | Due |', '| :---- | --: |', '| me    | Fri |', '', 'Final paragraph ^final', '',
    ].join('\n');

    it('changes exactly the edited line', () => {
      const out = reconcileMarkdown(original, serialized);
      expect(changedLines(original, out)).toBe(1);
      expect(out).toBe(original.replace('planning session.', 'planning session. Today.'));
    });
  });

  describe('safety', () => {
    it('falls back to the editor output when the original cannot be aligned', () => {
      expect(reconcileMarkdown('', 'New note\n')).toBe('New note\n');
    });

    it('returns the editor output unchanged when there is nothing to reuse', () => {
      const serialized = 'Totally\n\nDifferent\n';
      expect(reconcileMarkdown('Old\n\nText\n', serialized)).toBe(serialized);
    });

    it('result is always semantically equal to the editor output', () => {
      const cases: Array<[string, string]> = [
        ['- a\n- b\n', '* a\n* b\n\n* c\n'],
        ['A\nB\n', 'A\nB\n\nC\n'],
        ['> q\n\nP\n', '> q edited\n\nP\n'],
        ['```\ncode\n```\n', '```\ncode\n```\n\nafter\n'],
      ];
      for (const [original, serialized] of cases) {
        const out = reconcileMarkdown(original, serialized);
        expect(sameMarkdownStructure(out, serialized), JSON.stringify([original, serialized, out])).toBe(true);
      }
    });

    it('skips reconciliation for very large notes', () => {
      const big = 'x'.repeat(300_000);
      expect(reconcileMarkdown(big, `${big} y\n`)).toBe(`${big} y\n`);
    });

    it('does not throw on odd input', () => {
      for (const [a, b] of [['', ''], ['\n\n', '\n'], ['- ', '* '], ['|', '|'], ['```', '```\n']]) {
        expect(() => reconcileMarkdown(a!, b!)).not.toThrow();
      }
    });
  });
});
