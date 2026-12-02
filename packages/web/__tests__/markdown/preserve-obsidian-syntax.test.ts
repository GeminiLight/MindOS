import { describe, expect, it } from 'vitest';
import { restoreObsidianSyntax } from '@/lib/markdown/preserve-obsidian-syntax';

// `restore(serialized, original)`: `serialized` is what the WYSIWYG editor wrote,
// `original` is the note as it was loaded.
const restore = (serialized: string, original = '') => restoreObsidianSyntax(serialized, original);

describe('restoreObsidianSyntax', () => {
  describe('normal paths', () => {
    it('restores an escaped wiki link', () => {
      expect(restore('See \\[\\[Target]] here.')).toBe('See [[Target]] here.');
    });

    it('restores alias, heading and block subpaths', () => {
      expect(restore('\\[\\[A|b]] \\[\\[A#H]] \\[\\[A#^x]]')).toBe('[[A|b]] [[A#H]] [[A#^x]]');
    });

    it('restores an escaped embed', () => {
      expect(restore('!\\[\\[pic.png]]')).toBe('![[pic.png]]');
    });

    it('restores links whose closing brackets were escaped too', () => {
      expect(restore('\\[\\[Target\\]\\]')).toBe('[[Target]]');
    });

    it('restores a callout marker in a blockquote', () => {
      expect(restore('> \\[!note] Title\n> body')).toBe('> [!note] Title\n> body');
    });

    it('restores a nested callout marker', () => {
      expect(restore('> > \\[!tip] Inner')).toBe('> > [!tip] Inner');
    });

    it('restores a tag at the start of a line', () => {
      expect(restore('\\#project text')).toBe('#project text');
    });

    it('restores a tag at the start of a list item or quote', () => {
      expect(restore('* \\#a\n1. \\#b\n> \\#c')).toBe('* #a\n1. #b\n> #c');
    });

    it('restores several links on one line', () => {
      expect(restore('\\[\\[A]] and \\[\\[B]]')).toBe('[[A]] and [[B]]');
    });
  });

  describe('boundary cases', () => {
    it('keeps an escape that the original note already had', () => {
      const original = 'Literal \\[\\[not a link]] here.';
      expect(restore(original, original)).toBe(original);
    });

    it('keeps an escaped # that the original note already had', () => {
      expect(restore('\\#notatag', '\\#notatag')).toBe('\\#notatag');
    });

    it('restores a new link even when another escaped one is intentional', () => {
      const original = 'Literal \\[\\[keep]] and [[Link]]';
      expect(restore('Literal \\[\\[keep]] and \\[\\[Link]]', original)).toBe(original);
    });

    it('does not turn an escaped heading into a heading', () => {
      // `\# Title` must stay escaped: unescaping would create a real heading.
      expect(restore('\\# Title')).toBe('\\# Title');
    });

    it('does not unescape a hash followed by a non-tag character', () => {
      expect(restore('\\#! and \\#\\#')).toBe('\\#! and \\#\\#');
    });

    it('leaves a single escaped bracket alone', () => {
      expect(restore('\\[not a link]')).toBe('\\[not a link]');
    });

    it('leaves fenced code untouched', () => {
      const code = '```\n\\[\\[Target]] \\#tag\n```';
      expect(restore(code)).toBe(code);
    });

    it('leaves inline code untouched', () => {
      const code = 'use `\\[\\[Target]]` here';
      expect(restore(code)).toBe(code);
    });

    it('does not let a link span lines', () => {
      expect(restore('\\[\\[Tar\nget]]')).toBe('\\[\\[Tar\nget]]');
    });

    it('handles unicode targets and tags', () => {
      expect(restore('\\[\\[中文笔记]]\n\\#中文标签')).toBe('[[中文笔记]]\n#中文标签');
    });

    it('returns markdown without escapes unchanged', () => {
      expect(restore('plain [[Target]] #tag')).toBe('plain [[Target]] #tag');
    });
  });

  describe('error paths', () => {
    it('handles empty input', () => {
      expect(restore('')).toBe('');
    });

    it('does not throw on odd input', () => {
      for (const odd of ['\\', '\\[\\[', ']]', '```', '\\#', '> \\[!', '\\[\\[]]']) {
        expect(() => restore(odd)).not.toThrow();
      }
    });

    it('does not restore an empty link', () => {
      expect(restore('\\[\\[]]')).toBe('\\[\\[]]');
    });
  });
});
