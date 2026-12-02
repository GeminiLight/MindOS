/**
 * Minimal-diff saving for the WYSIWYG editor.
 *
 * Crepe re-serialises the whole document on every edit, in its own style:
 * `-` bullets become `*`, tight lists become loose, blank lines appear after
 * headings, table delimiter rows are re-padded. Editing one word in a 30-line
 * Obsidian note changed 23 lines — noise in every diff, every sync, and a
 * real rendering change where a tight list turns loose.
 *
 * `reconcileMarkdown(original, serialized)` keeps the note as it was wherever
 * the user did not change it:
 *
 *  1. Parse both into top-level blocks and compare them *structurally* (mdast
 *     without positions or list spacing), so style differences do not count.
 *  2. Align the two block sequences (LCS). Blocks that match emit the original
 *     source verbatim; changed blocks emit the editor's text. Lists are
 *     aligned item by item, and changed items take the original list marker.
 *  3. Between blocks that were neighbours in the original, reuse the original
 *     separator; elsewhere use a blank line.
 *
 * Safety: the result is parsed again and must be structurally identical to
 * the editor output. If not — or if anything is ambiguous, too large or
 * throws — the editor output is returned unchanged. The worst case is
 * therefore today's behaviour; the reconciled text can never mean something
 * different from what the user sees in the editor.
 */

import { remark } from 'remark';
import remarkGfm from 'remark-gfm';
import { remarkObsidianEditorSyntax } from './obsidian-mdast';

type Point = { offset?: number };
type MdNode = {
  type: string;
  ordered?: boolean | null;
  checked?: boolean | null;
  spread?: boolean | null;
  children?: MdNode[];
  position?: { start?: Point; end?: Point };
  [key: string]: unknown;
};

/** Above this size the cost of two parses per edit is not worth it. */
const MAX_CHARS = 200_000;
/** Bound the LCS table; beyond this, alignment falls back to the editor output. */
const MAX_LCS_CELLS = 4_000_000;

const processor = remark().use(remarkGfm).use(remarkObsidianEditorSyntax);

function parse(markdown: string): MdNode {
  return processor.runSync(processor.parse(markdown), markdown) as unknown as MdNode;
}

/* ── structural comparison ───────────────────────────────────────────────── */

/**
 * mdast without what style or layout decides: source positions, list spacing
 * (tight vs loose) and plugin `data`. Two blocks with equal keys render the
 * same content; which one is written only affects formatting.
 */
const IGNORED_KEYS = new Set(['position', 'spread', 'data']);

function structureKey(node: MdNode): string {
  return JSON.stringify(node, (key, value) => (IGNORED_KEYS.has(key) ? undefined : value));
}

/** True when two markdown strings have the same block structure and content. */
export function sameMarkdownStructure(a: string, b: string): boolean {
  const left = parse(a).children ?? [];
  const right = parse(b).children ?? [];
  if (left.length !== right.length) return false;
  return left.every((node, i) => structureKey(node) === structureKey(right[i]!));
}

/* ── alignment ───────────────────────────────────────────────────────────── */

type Op =
  | { kind: 'equal'; o: number; s: number }
  | { kind: 'replace'; o: number; s: number }
  | { kind: 'delete'; o: number }
  | { kind: 'insert'; s: number };

/** LCS alignment, with adjacent delete/insert runs paired up as replacements. */
function align(original: string[], serialized: string[]): Op[] | null {
  const n = original.length;
  const m = serialized.length;
  if ((n + 1) * (m + 1) > MAX_LCS_CELLS) return null;

  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i]![j] = original[i] === serialized[j]
        ? table[i + 1]![j + 1]! + 1
        : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }

  const raw: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (original[i] === serialized[j]) { raw.push({ kind: 'equal', o: i, s: j }); i += 1; j += 1; }
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) { raw.push({ kind: 'delete', o: i }); i += 1; }
    else { raw.push({ kind: 'insert', s: j }); j += 1; }
  }
  while (i < n) raw.push({ kind: 'delete', o: i++ });
  while (j < m) raw.push({ kind: 'insert', s: j++ });

  // Pair each run of deletions with the insertions next to it: those are
  // edits of the same block, and keeping them anchored preserves separators.
  const ops: Op[] = [];
  for (let k = 0; k < raw.length;) {
    if (raw[k]!.kind === 'equal') { ops.push(raw[k]!); k += 1; continue; }
    const deletes: number[] = [];
    const inserts: number[] = [];
    while (k < raw.length && raw[k]!.kind !== 'equal') {
      const op = raw[k]!;
      if (op.kind === 'delete') deletes.push(op.o);
      else if (op.kind === 'insert') inserts.push(op.s);
      k += 1;
    }
    const pairs = Math.min(deletes.length, inserts.length);
    for (let p = 0; p < pairs; p += 1) ops.push({ kind: 'replace', o: deletes[p]!, s: inserts[p]! });
    for (let p = pairs; p < deletes.length; p += 1) ops.push({ kind: 'delete', o: deletes[p]! });
    for (let p = pairs; p < inserts.length; p += 1) ops.push({ kind: 'insert', s: inserts[p]! });
  }
  return ops;
}

/* ── source slicing ──────────────────────────────────────────────────────── */

type Block = { node: MdNode; start: number; end: number; key: string };

function blocksOf(nodes: MdNode[] | undefined): Block[] | null {
  const blocks: Block[] = [];
  for (const node of nodes ?? []) {
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (typeof start !== 'number' || typeof end !== 'number') return null;
    blocks.push({ node, start, end, key: structureKey(node) });
  }
  return blocks;
}

type Piece = { text: string; anchor?: number };

/**
 * Join pieces. Between two pieces anchored to consecutive original blocks the
 * original separator is reused; otherwise `fallbackGap`.
 */
function join(pieces: Piece[], source: string, blocks: Block[], fallbackGap: string): string {
  let out = '';
  pieces.forEach((piece, index) => {
    if (index > 0) {
      const prev = pieces[index - 1]!;
      const adjacent = prev.anchor !== undefined && piece.anchor === prev.anchor + 1;
      out += adjacent ? source.slice(blocks[prev.anchor!]!.end, blocks[piece.anchor!]!.start) : fallbackGap;
    }
    out += piece.text;
  });
  return out;
}

/* ── recursive reconciliation ────────────────────────────────────────────── */

const BULLET_RE = /^[-*+]/;
const ORDERED_RE = /^(\d+)([.)])/;
const TASK_BOX_RE = /^([-*+]|\d+[.)])(\s+)\[[ xX]\]/;

/** Column of `offset` within its line. */
function column(source: string, offset: number): number {
  return offset - (source.lastIndexOf('\n', offset - 1) + 1);
}

/**
 * Move a block's continuation lines from one indentation to another, so text
 * taken from the editor output fits where the original block sat (e.g. inside
 * a list item). The first line is placed by the caller.
 */
function reindent(text: string, fromCol: number, toCol: number): string {
  if (fromCol === toCol) return text;
  const lines = text.split('\n');
  return [lines[0]!, ...lines.slice(1).map((line) => {
    if (!line.trim()) return '';
    const strip = Math.min(fromCol, line.length - line.trimStart().length);
    return ' '.repeat(toCol) + line.slice(strip);
  })].join('\n');
}

/** Give a serialized list item the original list's marker style. */
function restyleItem(text: string, originalFirstItem: string): string {
  const bullet = originalFirstItem.match(BULLET_RE)?.[0];
  if (bullet) return text.replace(BULLET_RE, bullet);
  const delimiter = originalFirstItem.match(ORDERED_RE)?.[2];
  if (delimiter) return text.replace(ORDERED_RE, (_m, number: string) => `${number}${delimiter}`);
  return text;
}

/** Containers whose children can be substituted in place, keeping the rest. */
const IN_PLACE = new Set(['listItem', 'table']);

/**
 * Text, positioned where `o` sits in the original, that means what `s` means.
 * Reuses the original source for every part of `o` that did not change.
 */
function reconcileNode(o: MdNode, oSrc: string, s: MdNode, sSrc: string): string {
  const oStart = o.position!.start!.offset!;
  const oEnd = o.position!.end!.offset!;
  const sStart = s.position!.start!.offset!;
  const sEnd = s.position!.end!.offset!;
  if (structureKey(o) === structureKey(s)) return oSrc.slice(oStart, oEnd);

  if (o.type === 'list' && s.type === 'list') {
    const list = reconcileList(o, oSrc, s, sSrc);
    if (list !== null) return list;
  }

  if (o.type === s.type && IN_PLACE.has(o.type)) {
    const oKids = blocksOf(o.children);
    const sKids = blocksOf(s.children);
    if (oKids && sKids && oKids.length === sKids.length && oKids.every((k, i) => k.node.type === sKids[i]!.node.type)) {
      let text = oSrc.slice(oStart, oEnd);
      // Back to front, so earlier offsets stay valid while splicing.
      for (let i = oKids.length - 1; i >= 0; i -= 1) {
        const ok = oKids[i]!;
        if (ok.key === sKids[i]!.key) continue;
        const replacement = reconcileNode(ok.node, oSrc, sKids[i]!.node, sSrc);
        text = text.slice(0, ok.start - oStart) + replacement + text.slice(ok.end - oStart);
      }
      // A task toggle changes only the checkbox, which no child carries.
      if (o.type === 'listItem' && o.checked !== s.checked && typeof s.checked === 'boolean') {
        text = text.replace(TASK_BOX_RE, (_m, marker: string, gap: string) => `${marker}${gap}[${s.checked ? 'x' : ' '}]`);
      }
      return text;
    }
  }

  const replacement = reindent(sSrc.slice(sStart, sEnd), column(sSrc, sStart), column(oSrc, oStart));
  return o.type === 'listItem' ? restyleItem(replacement, oSrc.slice(oStart, oEnd)) : replacement;
}

/** Reconcile a changed list item by item; null when the lists are not comparable. */
function reconcileList(
  original: MdNode, originalSource: string,
  serialized: MdNode, serializedSource: string,
): string | null {
  if (Boolean(original.ordered) !== Boolean(serialized.ordered)) return null;

  const oItems = blocksOf(original.children);
  const sItems = blocksOf(serialized.children);
  if (!oItems || !sItems || oItems.length === 0) return null;

  const ops = align(oItems.map((b) => b.key), sItems.map((b) => b.key));
  if (!ops) return null;

  const firstItem = originalSource.slice(oItems[0]!.start, oItems[0]!.end);
  const listColumn = column(originalSource, oItems[0]!.start);
  const pieces: Piece[] = [];
  for (const op of ops) {
    if (op.kind === 'equal') {
      pieces.push({ text: originalSource.slice(oItems[op.o]!.start, oItems[op.o]!.end), anchor: op.o });
    } else if (op.kind === 'replace') {
      pieces.push({ text: reconcileNode(oItems[op.o]!.node, originalSource, sItems[op.s]!.node, serializedSource), anchor: op.o });
    } else if (op.kind === 'insert') {
      const item = sItems[op.s]!;
      const text = reindent(serializedSource.slice(item.start, item.end), column(serializedSource, item.start), listColumn);
      pieces.push({ text: restyleItem(text, firstItem) });
    }
  }
  const gap = original.spread ? '\n\n' : '\n';
  return join(pieces, originalSource, oItems, gap + ' '.repeat(listColumn));
}

/* ── entry point ─────────────────────────────────────────────────────────── */

/**
 * Return `serialized`, rewritten to reuse `original`'s source for everything
 * the user did not change. Always structurally equal to `serialized`.
 */
export function reconcileMarkdown(original: string, serialized: string): string {
  if (original === serialized) return serialized;
  if (!original.trim() || !serialized.trim()) return serialized;
  if (original.length > MAX_CHARS || serialized.length > MAX_CHARS) return serialized;

  try {
    const oBlocks = blocksOf(parse(original).children);
    const sBlocks = blocksOf(parse(serialized).children);
    if (!oBlocks || !sBlocks || oBlocks.length === 0 || sBlocks.length === 0) return serialized;

    const ops = align(oBlocks.map((b) => b.key), sBlocks.map((b) => b.key));
    if (!ops) return serialized;
    if (!ops.some((op) => op.kind === 'equal' || op.kind === 'replace')) return serialized;

    const pieces: Piece[] = [];
    for (const op of ops) {
      if (op.kind === 'equal') {
        const b = oBlocks[op.o]!;
        pieces.push({ text: original.slice(b.start, b.end), anchor: op.o });
      } else if (op.kind === 'replace') {
        const o = oBlocks[op.o]!;
        const s = sBlocks[op.s]!;
        pieces.push({ text: reconcileNode(o.node, original, s.node, serialized), anchor: op.o });
      } else if (op.kind === 'insert') {
        const s = sBlocks[op.s]!;
        pieces.push({ text: serialized.slice(s.start, s.end) });
      }
    }

    const first = pieces[0]!;
    const last = pieces[pieces.length - 1]!;
    const leading = first.anchor === 0 ? original.slice(0, oBlocks[0]!.start) : serialized.slice(0, sBlocks[0]!.start);
    const trailing = last.anchor === oBlocks.length - 1
      ? original.slice(oBlocks[oBlocks.length - 1]!.end)
      : serialized.slice(sBlocks[sBlocks.length - 1]!.end);

    const result = leading + join(pieces, original, oBlocks, '\n\n') + trailing;
    // The guard that makes this safe: never write something that means
    // anything other than what the editor shows.
    return sameMarkdownStructure(result, serialized) ? result : serialized;
  } catch {
    return serialized;
  }
}
