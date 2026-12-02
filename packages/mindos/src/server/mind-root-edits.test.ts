import { describe, expect, it } from 'vitest';
import {
  appendSeparatorFor,
  findMarkdownHeading,
  insertAfterHeadingInText,
  insertLinesInText,
  KnowledgeEditError,
  replaceLinesInText,
  replaceSectionInText,
} from './mind-root-edits.js';

/**
 * The text edits every host applies to a knowledge file: the HTTP file
 * route, the Web agent tools and unattended automations. They used to be
 * three hand-written copies that disagreed on headings and sections.
 */

const doc = ['# Title', '', 'intro', '', '## A', 'a1', 'a2', '', '## B', 'b1'].join('\n');

describe('line edits', () => {
  it('inserts after an index, or at the top for -1', () => {
    expect(insertLinesInText('x\ny', 0, ['new'])).toBe('x\nnew\ny');
    expect(insertLinesInText('x\ny', -1, ['new'])).toBe('new\nx\ny');
  });

  it('replaces an inclusive line range', () => {
    expect(replaceLinesInText('a\nb\nc\nd', 1, 2, ['X'])).toBe('a\nX\nd');
  });

  it.each([
    [() => insertLinesInText('a\nb', 2, ['x']), /Invalid after_index/],
    [() => replaceLinesInText('a\nb', -1, 0, ['x']), /indices must be >= 0/],
    [() => replaceLinesInText('a\nb', 1, 0, ['x']), /Invalid range/],
    [() => replaceLinesInText('a\nb', 5, 5, ['x']), /Invalid line index/],
  ])('rejects an out-of-range edit as a 400 INVALID_RANGE', (edit, message) => {
    try {
      edit();
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(KnowledgeEditError);
      expect(error).toMatchObject({ code: 'INVALID_RANGE', statusCode: 400 });
      expect((error as Error).message).toMatch(message);
    }
  });
});

describe('heading edits', () => {
  it('finds a heading with or without its # marks', () => {
    const lines = doc.split('\n');
    expect(findMarkdownHeading(lines, '## A')).toBe(4);
    expect(findMarkdownHeading(lines, 'A')).toBe(4);
    expect(findMarkdownHeading(lines, 'Missing')).toBe(-1);
  });

  it('inserts after a heading, past the blank lines under it', () => {
    expect(insertAfterHeadingInText('# T\n\nbody', '# T', 'new')).toBe('# T\n\n\nnew\nbody');
  });

  it('replaces a section up to the next heading of the same or higher level, keeping that heading', () => {
    expect(replaceSectionInText(doc, 'A', 'replaced')).toBe(['# Title', '', 'intro', '', '## A', '', 'replaced', '', '## B', 'b1'].join('\n'));
  });

  it('replaces a last section to the end of the file', () => {
    expect(replaceSectionInText(doc, '## B', 'end')).toBe(['# Title', '', 'intro', '', '## A', 'a1', 'a2', '', '## B', '', 'end'].join('\n'));
  });

  it('reports a missing heading as a 404 HEADING_NOT_FOUND', () => {
    expect(() => replaceSectionInText(doc, 'Nope', 'x')).toThrow(expect.objectContaining({ code: 'HEADING_NOT_FOUND', statusCode: 404 }));
    expect(() => insertAfterHeadingInText(doc, 'Nope', 'x')).toThrow(/Heading not found: "Nope"/);
  });
});

describe('appendSeparatorFor', () => {
  it('starts a new paragraph unless the file is empty or already ends with one', () => {
    expect(appendSeparatorFor('')).toBe('');
    expect(appendSeparatorFor('a\n\n')).toBe('');
    expect(appendSeparatorFor('a\n')).toBe('\n');
    expect(appendSeparatorFor('a')).toBe('\n');
  });
});
