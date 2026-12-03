import { describe, expect, it } from 'vitest';
import { isBlockIdLine, isCalloutLine, parseCalloutMarker, parseTrailingBlockId } from './obsidian-block.js';

describe('parseCalloutMarker', () => {
  it('reads type, fold and title from the first line', () => {
    expect(parseCalloutMarker('[!Warning]- Careful here\nbody')).toEqual({
      raw: '[!Warning]-', type: 'warning', fold: '-', title: 'Careful here',
    });
  });

  it('returns an empty title when none is written', () => {
    expect(parseCalloutMarker('[!note]')).toEqual({ raw: '[!note]', type: 'note', fold: '', title: '' });
    expect(parseCalloutMarker('[!tip]+\nbody')?.title).toBe('');
  });

  it('accepts hyphenated and unicode-free word types', () => {
    expect(parseCalloutMarker('[!my-type_2] x')?.type).toBe('my-type_2');
  });

  it('only matches at the very start', () => {
    expect(parseCalloutMarker(' [!note]')).toBeNull();
    expect(parseCalloutMarker('see [!note]')).toBeNull();
  });

  it('rejects empty, spaced or unterminated markers', () => {
    expect(parseCalloutMarker('')).toBeNull();
    expect(parseCalloutMarker('[!]')).toBeNull();
    expect(parseCalloutMarker('[!two words]')).toBeNull();
    expect(parseCalloutMarker('[!note')).toBeNull();
  });
});

describe('isCalloutLine', () => {
  it('matches a blockquote line that opens a callout, at any nesting', () => {
    expect(isCalloutLine('> [!note] Title')).toBe(true);
    expect(isCalloutLine('  >[!info]')).toBe(true);
    expect(isCalloutLine('> > [!tip]- nested')).toBe(true);
  });

  it('ignores plain quotes and markers outside a quote', () => {
    expect(isCalloutLine('> just a quote')).toBe(false);
    expect(isCalloutLine('[!note] not quoted')).toBe(false);
    expect(isCalloutLine('> \\[!note] escaped')).toBe(false);
  });
});

describe('parseTrailingBlockId', () => {
  it('finds a trailing id and where its caret sits', () => {
    const text = 'Some paragraph ^abc-123';
    const found = parseTrailingBlockId(text);
    expect(found).toEqual({ id: 'abc-123', index: text.indexOf('^') });
  });

  it('tolerates trailing whitespace', () => {
    expect(parseTrailingBlockId('Text ^id_1  ')?.id).toBe('id_1');
  });

  it('requires whitespace before the caret', () => {
    expect(parseTrailingBlockId('x^id')).toBeNull();
    expect(parseTrailingBlockId('^id')).toBeNull();
  });

  it('rejects ids with other characters or not at the end', () => {
    expect(parseTrailingBlockId('Text ^bad.id')).toBeNull();
    expect(parseTrailingBlockId('Text ^id and more')).toBeNull();
    expect(parseTrailingBlockId('Text ^')).toBeNull();
    expect(parseTrailingBlockId('')).toBeNull();
  });

  it('isBlockIdLine mirrors parseTrailingBlockId', () => {
    expect(isBlockIdLine('- item ^x')).toBe(true);
    expect(isBlockIdLine('2^10')).toBe(false);
  });
});
