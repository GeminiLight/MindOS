/**
 * Milkdown plugins that make Obsidian syntax first-class in the WYSIWYG editor.
 *
 * Each construct becomes an inline atom node whose `raw` attribute holds the
 * exact source text. Parsing goes through `remarkObsidianEditorSyntax`; writing
 * hands `raw` back to remark, which emits it verbatim — so opening and editing
 * a note can no longer escape `[[links]]`, tags, callout markers or block ids.
 *
 * Node views render the same affordances as the reading view (navigable links
 * that know when their target is missing, tag chips, callout headers, dimmed
 * block ids) with plain DOM: link text always goes through `textContent`, never
 * markup, because it comes from note content.
 */

import { InputRule } from '@milkdown/kit/prose/inputrules';
import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';
import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import { $inputRule, $nodeSchema, $prose, $remark, $view } from '@milkdown/kit/utils';
import {
  parseCalloutMarker,
  parseInlineTags,
  parseWikiLinksInLine,
  resolveWikiLinkTarget,
} from '@geminilight/mindos/foundation/markdown';
import { resolveImagePath } from '@/lib/image';
import { encodePath } from '@/lib/utils';
import {
  OBSIDIAN_BLOCK_ID,
  OBSIDIAN_CALLOUT_MARKER,
  OBSIDIAN_TAG,
  OBSIDIAN_WIKILINK,
  remarkObsidianEditorSyntax,
} from './obsidian-mdast';
import { getEditorVaultIndex, subscribeEditorVaultIndex } from './vault-index-store';

type MdNode = { value?: string; [key: string]: unknown };
const str = (v: unknown) => (typeof v === 'string' ? v : '');

const IMAGE_RE = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;

/* ── wiki links and embeds ───────────────────────────────────────────────── */

type WikiLinkAttrs = {
  raw: string;
  target: string;
  alias: string;
  subpathType: string;
  subpathValue: string;
  embed: boolean;
};

/** Attributes for a raw `[[...]]` / `![[...]]`, or null when it is not one. */
export function wikiLinkAttrsFromRaw(raw: string): WikiLinkAttrs | null {
  const [link] = parseWikiLinksInLine(raw);
  if (!link || link.raw !== raw) return null;
  return {
    raw,
    target: link.target,
    alias: link.alias ?? '',
    subpathType: link.subpath?.type ?? '',
    subpathValue: link.subpath?.value ?? '',
    embed: link.isEmbed,
  };
}

export const wikiLinkSchema = $nodeSchema('obsidian_wikilink', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  attrs: {
    raw: { default: '' },
    target: { default: '' },
    alias: { default: '' },
    subpathType: { default: '' },
    subpathValue: { default: '' },
    embed: { default: false },
  },
  leafText: (node: ProseNode) => node.attrs.raw as string,
  parseDOM: [{
    tag: '[data-obsidian-wikilink]',
    getAttrs: (dom: HTMLElement) => wikiLinkAttrsFromRaw(dom.getAttribute('data-raw') ?? '') ?? false,
  }],
  toDOM: (node: ProseNode) => ['span', { 'data-obsidian-wikilink': '', 'data-raw': node.attrs.raw }, node.attrs.raw],
  parseMarkdown: {
    match: (node: MdNode) => node.type === OBSIDIAN_WIKILINK,
    runner: (state, node: MdNode, type) => {
      state.addNode(type, {
        raw: str(node.value),
        target: str(node.target),
        alias: str(node.alias),
        subpathType: str(node.subpathType),
        subpathValue: str(node.subpathValue),
        embed: node.embed === true,
      });
    },
  },
  toMarkdown: {
    match: (node: ProseNode) => node.type.name === 'obsidian_wikilink',
    runner: (state, node: ProseNode) => { state.addNode(OBSIDIAN_WIKILINK, undefined, node.attrs.raw as string); },
  },
}));

function wikiLinkLabel(attrs: WikiLinkAttrs): string {
  if (attrs.alias) return attrs.alias;
  if (!attrs.target) return attrs.subpathValue;
  return attrs.subpathType === 'heading' && attrs.subpathValue ? `${attrs.target} > ${attrs.subpathValue}` : attrs.target;
}

function renderWikiLink(host: HTMLElement, attrs: WikiLinkAttrs): void {
  const index = getEditorVaultIndex();
  const resolved = index && attrs.target ? resolveWikiLinkTarget(attrs.target, index.files, index.basenames) : null;
  host.replaceChildren();

  if (attrs.embed && IMAGE_RE.test(attrs.target)) {
    const img = document.createElement('img');
    img.className = 'editor-wikilink-image';
    img.src = resolveImagePath(resolved ? `/${resolved}` : attrs.target);
    img.alt = attrs.alias || attrs.target;
    host.append(img);
    return;
  }

  const anchor = document.createElement('a');
  anchor.className = attrs.embed ? 'editor-wikilink editor-wikilink--embed' : 'editor-wikilink';
  anchor.setAttribute('data-wikilink', attrs.target);
  const fragment = attrs.subpathValue
    ? `#${attrs.subpathType === 'block' ? `block-${attrs.subpathValue}` : attrs.subpathValue}`
    : '';
  if (resolved) {
    anchor.href = `/view/${encodePath(resolved)}${fragment}`;
  } else if (attrs.target) {
    anchor.href = `${/\.md$/i.test(attrs.target) ? attrs.target : `${attrs.target}.md`}${fragment}`;
  } else {
    anchor.href = fragment || '#';
  }
  if (index && attrs.target && !resolved) {
    anchor.setAttribute('data-wikilink-unresolved', 'true');
    anchor.title = `未找到：${attrs.target}`;
  }
  anchor.textContent = attrs.embed ? `↪ ${wikiLinkLabel(attrs)}` : wikiLinkLabel(attrs);
  host.append(anchor);
}

export const wikiLinkView = $view(wikiLinkSchema.node, () => (initial) => {
  let node = initial;
  const dom = document.createElement('span');
  dom.className = 'editor-wikilink-host';
  dom.contentEditable = 'false';
  const render = () => renderWikiLink(dom, node.attrs as WikiLinkAttrs);
  render();
  // The vault index loads after the editor; re-render to mark missing targets.
  const unsubscribe = subscribeEditorVaultIndex(render);
  return {
    dom,
    update: (next) => {
      if (next.type !== node.type) return false;
      node = next;
      render();
      return true;
    },
    ignoreMutation: () => true,
    destroy: unsubscribe,
  };
});

/** Typing `[[target]]` or `![[target]]` becomes a link node once it closes. */
export const wikiLinkInputRule = $inputRule((ctx) => new InputRule(
  /(!?)\[\[([^[\]\n]+)\]\]$/,
  (state, match, start, end) => {
    const attrs = wikiLinkAttrsFromRaw(match[0]);
    if (!attrs) return null;
    return state.tr.replaceWith(start, end, wikiLinkSchema.type(ctx).create(attrs));
  },
));

/* ── tags ────────────────────────────────────────────────────────────────── */

export const tagSchema = $nodeSchema('obsidian_tag', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  attrs: { tag: { default: '' } },
  leafText: (node: ProseNode) => `#${node.attrs.tag as string}`,
  parseDOM: [{
    tag: '[data-obsidian-tag]',
    getAttrs: (dom: HTMLElement) => {
      const tag = dom.getAttribute('data-tag') ?? '';
      return tag ? { tag } : false;
    },
  }],
  toDOM: (node: ProseNode) => ['span', { 'data-obsidian-tag': '', 'data-tag': node.attrs.tag }, `#${node.attrs.tag as string}`],
  parseMarkdown: {
    match: (node: MdNode) => node.type === OBSIDIAN_TAG,
    runner: (state, node: MdNode, type) => { state.addNode(type, { tag: str(node.tag) }); },
  },
  toMarkdown: {
    match: (node: ProseNode) => node.type.name === 'obsidian_tag',
    runner: (state, node: ProseNode) => { state.addNode(OBSIDIAN_TAG, undefined, `#${node.attrs.tag as string}`); },
  },
}));

export const tagView = $view(tagSchema.node, () => (initial) => {
  let node = initial;
  const dom = document.createElement('span');
  dom.className = 'markdown-tag editor-tag';
  dom.contentEditable = 'false';
  const render = () => {
    dom.setAttribute('data-tag', node.attrs.tag as string);
    dom.textContent = `#${node.attrs.tag as string}`;
  };
  render();
  return {
    dom,
    update: (next) => {
      if (next.type !== node.type) return false;
      node = next;
      render();
      return true;
    },
    ignoreMutation: () => true,
  };
});

/**
 * `#tag` followed by a space becomes a tag node. Only an exact, valid tag is
 * converted (`#1 ` and `# heading` are left alone), using the shared rules.
 */
export const tagInputRule = $inputRule((ctx) => new InputRule(
  /(^|\s)(#[\p{L}\p{N}_/-]+)\s$/u,
  (state, match, start, end) => {
    const token = match[2]!;
    const [tag] = parseInlineTags(token);
    if (!tag || tag.index !== 0 || tag.length !== token.length) return null;
    const from = start + match[1]!.length;
    return state.tr
      .replaceWith(from, end, tagSchema.type(ctx).create({ tag: tag.tag }))
      .insertText(' ');
  },
));

/* ── callout markers ─────────────────────────────────────────────────────── */

export const calloutMarkerSchema = $nodeSchema('obsidian_callout_marker', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  attrs: { raw: { default: '' }, calloutType: { default: 'note' }, fold: { default: '' } },
  leafText: (node: ProseNode) => node.attrs.raw as string,
  parseDOM: [{
    tag: '[data-obsidian-callout]',
    getAttrs: (dom: HTMLElement) => {
      const raw = dom.getAttribute('data-raw') ?? '';
      const marker = parseCalloutMarker(raw);
      return marker && marker.raw === raw ? { raw, calloutType: marker.type, fold: marker.fold } : false;
    },
  }],
  toDOM: (node: ProseNode) => ['span', { 'data-obsidian-callout': node.attrs.calloutType, 'data-raw': node.attrs.raw }, node.attrs.raw],
  parseMarkdown: {
    match: (node: MdNode) => node.type === OBSIDIAN_CALLOUT_MARKER,
    runner: (state, node: MdNode, type) => {
      state.addNode(type, { raw: str(node.value), calloutType: str(node.calloutType) || 'note', fold: str(node.fold) });
    },
  },
  toMarkdown: {
    match: (node: ProseNode) => node.type.name === 'obsidian_callout_marker',
    runner: (state, node: ProseNode) => { state.addNode(OBSIDIAN_CALLOUT_MARKER, undefined, node.attrs.raw as string); },
  },
}));

export const calloutMarkerView = $view(calloutMarkerSchema.node, () => (initial) => {
  let node = initial;
  const dom = document.createElement('span');
  dom.className = 'editor-callout-marker';
  dom.contentEditable = 'false';
  const render = () => {
    const type = node.attrs.calloutType as string;
    const fold = node.attrs.fold as string;
    dom.setAttribute('data-callout', type);
    dom.textContent = `${type.charAt(0).toUpperCase()}${type.slice(1)}${fold === '-' ? ' ▸' : fold === '+' ? ' ▾' : ''}`;
  };
  render();
  return {
    dom,
    update: (next) => {
      if (next.type !== node.type) return false;
      node = next;
      render();
      return true;
    },
    ignoreMutation: () => true,
  };
});

/**
 * Style the callout title — the text between the marker and the first line
 * break — as a header. A decoration, not a document change: the title stays
 * ordinary text in the paragraph, so what is written back is untouched.
 */
const calloutTitleKey = new PluginKey('obsidianCalloutTitle');

function calloutTitleDecorations(doc: ProseNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'blockquote') return true;
    const paragraph = node.firstChild;
    if (!paragraph || paragraph.type.name !== 'paragraph') return true;
    if (paragraph.firstChild?.type.name !== 'obsidian_callout_marker') return true;

    // Paragraph content starts at pos + 2 (blockquote open + paragraph open).
    const contentStart = pos + 2;
    const titleStart = contentStart + paragraph.firstChild.nodeSize;
    let titleEnd = contentStart + paragraph.content.size;
    paragraph.forEach((child, offset) => {
      if (child.type.name === 'hardbreak' && contentStart + offset < titleEnd && contentStart + offset >= titleStart) {
        titleEnd = contentStart + offset;
      }
    });
    if (titleEnd > titleStart) {
      decorations.push(Decoration.inline(titleStart, titleEnd, { class: 'editor-callout-title' }));
    }
    return true;
  });
  return DecorationSet.create(doc, decorations);
}

export const calloutTitlePlugin = $prose(() => new Plugin({
  key: calloutTitleKey,
  state: {
    init: (_config, state) => calloutTitleDecorations(state.doc),
    apply: (tr, previous) => (tr.docChanged ? calloutTitleDecorations(tr.doc) : previous),
  },
  props: {
    decorations: (state) => calloutTitleKey.getState(state) as DecorationSet,
  },
}));

/* ── block ids ───────────────────────────────────────────────────────────── */

export const blockIdSchema = $nodeSchema('obsidian_block_id', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  attrs: { blockId: { default: '' } },
  leafText: (node: ProseNode) => `^${node.attrs.blockId as string}`,
  parseDOM: [{
    tag: '[data-obsidian-block-id]',
    getAttrs: (dom: HTMLElement) => {
      const blockId = dom.getAttribute('data-obsidian-block-id') ?? '';
      return /^[A-Za-z0-9_-]+$/.test(blockId) ? { blockId } : false;
    },
  }],
  toDOM: (node: ProseNode) => ['span', { 'data-obsidian-block-id': node.attrs.blockId }, `^${node.attrs.blockId as string}`],
  parseMarkdown: {
    match: (node: MdNode) => node.type === OBSIDIAN_BLOCK_ID,
    runner: (state, node: MdNode, type) => { state.addNode(type, { blockId: str(node.blockId) }); },
  },
  toMarkdown: {
    match: (node: ProseNode) => node.type.name === 'obsidian_block_id',
    runner: (state, node: ProseNode) => { state.addNode(OBSIDIAN_BLOCK_ID, undefined, `^${node.attrs.blockId as string}`); },
  },
}));

export const blockIdView = $view(blockIdSchema.node, () => (initial) => {
  let node = initial;
  const dom = document.createElement('span');
  dom.className = 'editor-block-id';
  dom.contentEditable = 'false';
  const render = () => {
    dom.id = `block-${node.attrs.blockId as string}`;
    dom.textContent = `^${node.attrs.blockId as string}`;
  };
  render();
  return {
    dom,
    update: (next) => {
      if (next.type !== node.type) return false;
      node = next;
      render();
      return true;
    },
    ignoreMutation: () => true,
  };
});

/* ── bundle ──────────────────────────────────────────────────────────────── */

export const obsidianRemark = $remark('obsidianEditorSyntax', () => remarkObsidianEditorSyntax);

/** Everything to `editor.use()` before the editor is created. */
export const obsidianEditorPlugins = [
  obsidianRemark,
  wikiLinkSchema,
  tagSchema,
  calloutMarkerSchema,
  blockIdSchema,
  wikiLinkView,
  tagView,
  calloutMarkerView,
  blockIdView,
  calloutTitlePlugin,
  wikiLinkInputRule,
  tagInputRule,
].flat();
