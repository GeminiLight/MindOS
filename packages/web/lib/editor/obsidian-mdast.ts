/**
 * Obsidian syntax as first-class nodes for the WYSIWYG editor.
 *
 * Milkdown builds its document from mdast and writes markdown back with
 * remark-stringify. Left as plain text, `[[Target]]` is escaped on the way out
 * (`\[\[Target]]`) and `#tag` at line start becomes `\#tag` — every edit would
 * break the note. This remark plugin does two things:
 *
 *  - **parse**: splits text into dedicated mdast nodes for wiki links / embeds,
 *    inline tags, callout markers and block ids, so the editor can render them;
 *  - **stringify**: registers handlers that write each node's original source
 *    back verbatim, so nothing is ever escaped.
 *
 * Tokenisation reuses the shared vault parsers, so the editor, the reading view
 * and the link index agree on what is a link and what is a tag.
 *
 * Escapes the author wrote on purpose are respected. remark has already
 * removed backslashes from text values (`\[\[x]]` arrives as `[[x]]`), so each
 * candidate is checked against the original source slice; only syntax that is
 * unescaped in the source becomes a node.
 */

import type { Root } from 'mdast';
import {
  parseInlineTags,
  parseWikiLinksInLine,
} from '@geminilight/mindos/foundation/markdown';

export const OBSIDIAN_WIKILINK = 'obsidianWikiLink';
export const OBSIDIAN_TAG = 'obsidianTag';
export const OBSIDIAN_CALLOUT_MARKER = 'obsidianCalloutMarker';
export const OBSIDIAN_BLOCK_ID = 'obsidianBlockId';

type Position = { start?: { offset?: number }; end?: { offset?: number } };

type MdNode = {
  type: string;
  value?: string;
  children?: MdNode[];
  position?: Position;
  [key: string]: unknown;
};

/** Nodes whose content is literal or already a link; never split inside. */
const SKIP = new Set(['code', 'inlineCode', 'html', 'link', 'linkReference', 'image', 'imageReference', 'definition', 'yaml', 'toml', 'math', 'inlineMath']);
const BLOCK_WITH_INLINE = new Set(['paragraph', 'heading']);

const CALLOUT_RE = /^\[!([\w-]+)\]([+-]?)/;
const BLOCK_ID_RE = /(\s)\^([A-Za-z0-9_-]+)\s*$/;

/* ── source-awareness ────────────────────────────────────────────────────── */

function sourceSlice(node: MdNode, source: string): string | null {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (typeof start !== 'number' || typeof end !== 'number' || !source) return null;
  return source.slice(start, end);
}

/** A multiset that hands out each allowed string a limited number of times. */
function budget(values: string[]): (value: string) => boolean {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return (value) => {
    const left = counts.get(value) ?? 0;
    if (left <= 0) return false;
    counts.set(value, left - 1);
    return true;
  };
}

function precededByOddBackslashes(text: string, index: number): boolean {
  let n = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) n += 1;
  return n % 2 === 1;
}

/* ── splitting text ──────────────────────────────────────────────────────── */

function wikiLinkNode(link: ReturnType<typeof parseWikiLinksInLine>[number]): MdNode {
  return {
    type: OBSIDIAN_WIKILINK,
    value: link.raw,
    target: link.target,
    alias: link.alias ?? '',
    subpathType: link.subpath?.type ?? '',
    subpathValue: link.subpath?.value ?? '',
    embed: link.isEmbed,
  };
}

function splitTags(value: string, allowTag: ((tag: string) => boolean) | null): MdNode[] {
  const out: MdNode[] = [];
  let cursor = 0;
  for (const tag of parseInlineTags(value)) {
    if (allowTag && !allowTag(tag.tag)) continue;
    if (tag.index > cursor) out.push({ type: 'text', value: value.slice(cursor, tag.index) });
    out.push({ type: OBSIDIAN_TAG, value: `#${tag.tag}`, tag: tag.tag });
    cursor = tag.index + tag.length;
  }
  if (cursor < value.length) out.push({ type: 'text', value: value.slice(cursor) });
  return out;
}

/** Split one text node into text, wiki link and tag nodes. Null when unchanged. */
function splitText(node: MdNode, source: string): MdNode[] | null {
  const value = node.value ?? '';
  if (!value.includes('[[') && !value.includes('#')) return null;

  // When the source differs from the value, it contained escapes or entities:
  // only accept tokens that also appear unescaped in the source.
  const slice = sourceSlice(node, source);
  const escaped = slice !== null && slice !== value;
  const allowLink = escaped ? budget(parseWikiLinksInLine(slice).map((l) => l.raw)) : null;
  const allowTag = escaped
    ? budget(parseInlineTags(slice).filter((t) => !precededByOddBackslashes(slice, t.index)).map((t) => t.tag))
    : null;

  const out: MdNode[] = [];
  let cursor = 0;
  for (const link of parseWikiLinksInLine(value)) {
    if (allowLink && !allowLink(link.raw)) continue;
    if (link.index > cursor) out.push(...splitTags(value.slice(cursor, link.index), allowTag));
    out.push(wikiLinkNode(link));
    cursor = link.index + link.length;
  }
  if (cursor < value.length) out.push(...splitTags(value.slice(cursor), allowTag));

  const changed = out.length !== 1 || out[0]!.type !== 'text';
  return changed ? out : null;
}

/* ── block-level markers ─────────────────────────────────────────────────── */

/** `> [!type]± Title` — replace the marker at the start of a callout. */
function markCallout(blockquote: MdNode, source: string): void {
  const paragraph = blockquote.children?.[0];
  if (paragraph?.type !== 'paragraph') return;
  const first = paragraph.children?.[0];
  if (first?.type !== 'text' || typeof first.value !== 'string') return;

  const match = CALLOUT_RE.exec(first.value);
  if (!match) return;
  const slice = sourceSlice(first, source);
  if (slice !== null && !slice.startsWith('[!')) return; // `\[!note]` stays text

  const marker: MdNode = {
    type: OBSIDIAN_CALLOUT_MARKER,
    value: match[0],
    calloutType: match[1]!.toLowerCase(),
    fold: match[2] ?? '',
  };
  const rest = first.value.slice(match[0].length);
  paragraph.children!.splice(0, 1, marker, ...(rest ? [{ type: 'text', value: rest }] : []));
}

/** `text ^block-id` at the end of a paragraph or heading. */
function markBlockId(block: MdNode, source: string): void {
  const children = block.children;
  const last = children?.[children.length - 1];
  if (last?.type !== 'text' || typeof last.value !== 'string') return;

  const match = BLOCK_ID_RE.exec(last.value);
  if (!match) return;
  const slice = sourceSlice(last, source);
  if (slice !== null && !new RegExp(`(?<!\\\\)\\^${match[2]}\\s*$`).test(slice)) return;

  const keep = last.value.slice(0, match.index + 1); // keeps the separating space
  const marker: MdNode = { type: OBSIDIAN_BLOCK_ID, value: `^${match[2]}`, blockId: match[2] };
  children!.splice(children!.length - 1, 1, ...(keep ? [{ type: 'text', value: keep }] : []), marker);
}

/* ── walk ────────────────────────────────────────────────────────────────── */

function walk(node: MdNode, source: string): void {
  if (node.type === 'blockquote') markCallout(node, source);

  const children = node.children;
  if (children) {
    const next: MdNode[] = [];
    for (const child of children) {
      if (SKIP.has(child.type)) { next.push(child); continue; }
      if (child.type === 'text') {
        const split = splitText(child, source);
        if (split) { next.push(...split); continue; }
        next.push(child);
        continue;
      }
      walk(child, source);
      next.push(child);
    }
    node.children = next;
  }

  if (BLOCK_WITH_INLINE.has(node.type)) markBlockId(node, source);
}

/* ── plugin ──────────────────────────────────────────────────────────────── */

/** Every node keeps its source in `value`; writing it back is the identity. */
const writeVerbatim = (node: { value?: string }) => node.value ?? '';

export function remarkObsidianEditorSyntax(this: unknown) {
  const processor = this as { data?: (key?: string) => Record<string, unknown> } | undefined;
  if (processor && typeof processor.data === 'function') {
    const data = processor.data() as { toMarkdownExtensions?: unknown[] };
    (data.toMarkdownExtensions ??= []).push({
      handlers: {
        [OBSIDIAN_WIKILINK]: writeVerbatim,
        [OBSIDIAN_TAG]: writeVerbatim,
        [OBSIDIAN_CALLOUT_MARKER]: writeVerbatim,
        [OBSIDIAN_BLOCK_ID]: writeVerbatim,
      },
    });
  }

  return (tree: Root, file?: { value?: unknown }) => {
    const source = typeof file?.value === 'string' ? file.value : '';
    walk(tree as unknown as MdNode, source);
  };
}

export default remarkObsidianEditorSyntax;
