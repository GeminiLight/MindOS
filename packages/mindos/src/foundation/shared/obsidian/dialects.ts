/**
 * Obsidian dialects: the syntax Obsidian and its plugins leave inside notes.
 *
 * Migration is about these, not about plugin code. A plugin can be uninstalled
 * tomorrow; the `status:: active` fields, `📅 2026-11-10` task dates and
 * ```dataview blocks it taught the user to write stay in their files forever.
 * Each dialect here records what it looks like, which plugin introduced it, how
 * MindOS intends to support it (`mode`) and what MindOS does with it today
 * (`status`). Statuses must stay honest — they drive the user-facing report.
 *
 * Pure: content in, counts out. No fs, no locale — labels live in the UI.
 */

import { parseInlineTags } from '../markdown/inline-tag.js';
import { maskInlineCode, parseWikiLinks } from '../markdown/wiki-link.js';

/** How MindOS intends to support a dialect. */
export type DialectMode =
  /** MindOS parses and renders it itself, everywhere (Web, Desktop, Agent). */
  | 'native'
  /** Needs the plugin's own logic; run it in real Obsidian via its CLI. */
  | 'bridge'
  /** An open file format MindOS renders directly, without the plugin. */
  | 'format'
  /** Plugin UI or editor behaviour; stays in Obsidian. */
  | 'obsidian';

/** What MindOS does with a dialect today. */
export type DialectStatus =
  /** Understood and rendered as Obsidian would. */
  | 'supported'
  /** Shown as plain text: nothing is lost, but nothing is interpreted. */
  | 'readable'
  /** Not handled yet; may show as raw syntax. */
  | 'not-yet'
  /** Only works inside Obsidian. */
  | 'obsidian-only';

export type DialectId =
  | 'wikilink' | 'embed' | 'callout' | 'tag' | 'block-id' | 'canvas'
  | 'dataview-inline-field' | 'dataview-query' | 'dataviewjs'
  | 'tasks-metadata' | 'tasks-query'
  | 'templater' | 'kanban' | 'excalidraw' | 'admonition';

export type DialectDefinition = {
  id: DialectId;
  /** Obsidian community plugin id that introduced it, or `core`. */
  plugin: string;
  mode: DialectMode;
  status: DialectStatus;
};

export const OBSIDIAN_DIALECTS: readonly DialectDefinition[] = [
  { id: 'wikilink', plugin: 'core', mode: 'native', status: 'supported' },
  { id: 'embed', plugin: 'core', mode: 'native', status: 'supported' },
  { id: 'callout', plugin: 'core', mode: 'native', status: 'supported' },
  { id: 'tag', plugin: 'core', mode: 'native', status: 'supported' },
  { id: 'block-id', plugin: 'core', mode: 'native', status: 'supported' },
  { id: 'canvas', plugin: 'core', mode: 'format', status: 'supported' },
  { id: 'dataview-inline-field', plugin: 'dataview', mode: 'native', status: 'readable' },
  { id: 'dataview-query', plugin: 'dataview', mode: 'native', status: 'not-yet' },
  { id: 'dataviewjs', plugin: 'dataview', mode: 'bridge', status: 'not-yet' },
  { id: 'tasks-metadata', plugin: 'obsidian-tasks-plugin', mode: 'native', status: 'readable' },
  { id: 'tasks-query', plugin: 'obsidian-tasks-plugin', mode: 'native', status: 'not-yet' },
  { id: 'templater', plugin: 'templater-obsidian', mode: 'bridge', status: 'not-yet' },
  { id: 'kanban', plugin: 'obsidian-kanban', mode: 'format', status: 'readable' },
  { id: 'excalidraw', plugin: 'obsidian-excalidraw-plugin', mode: 'format', status: 'not-yet' },
  { id: 'admonition', plugin: 'obsidian-admonition', mode: 'native', status: 'readable' },
];

export const OBSIDIAN_DIALECT_BY_ID: ReadonlyMap<DialectId, DialectDefinition> =
  new Map(OBSIDIAN_DIALECTS.map((d) => [d.id, d]));

/* ── structure scan ──────────────────────────────────────────────────────── */

type MarkdownStructure = {
  frontmatter: string;
  /** First word of each fenced block's info string, lowercased. */
  fences: string[];
  /** Lines outside frontmatter and fences, with inline code masked out. */
  body: string[];
};

function scanStructure(content: string): MarkdownStructure {
  const lines = content.split(/\r?\n/);
  const fences: string[] = [];
  const body: string[] = [];
  let frontmatter = '';
  let index = 0;

  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
    // Unterminated frontmatter swallows the file, matching how Obsidian reads it.
    const stop = end === -1 ? lines.length : end;
    frontmatter = lines.slice(1, stop).join('\n');
    index = stop + 1;
  }

  let fence: string | null = null;
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const marker = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1]!.startsWith(fence[0]!) && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = null;
      continue;
    }
    if (marker) {
      fence = marker[1]!;
      fences.push((marker[2] ?? '').trim().split(/\s+/)[0]!.toLowerCase());
      continue;
    }
    body.push(maskInlineCode(line));
  }

  return { frontmatter, fences, body };
}

/* ── detectors ───────────────────────────────────────────────────────────── */

// `Key:: value` at line start, optionally behind a list marker or task box. The
// key must start with a letter or digit and holds no punctuation, so prose like
// `std::vector` does not qualify.
const LINE_FIELD_RE = /^\s*(?:[-*+]\s+(?:\[.\]\s+)?)?[\p{L}\p{N}_][\p{L}\p{N}_ -]*::(?:\s|$)/u;
// `[key:: value]` / `(key:: value)` inline.
const BRACKET_FIELD_RE = /[[(][\p{L}\p{N}_][\p{L}\p{N}_ -]*::\s?[^\])\n]*[\])]/gu;
const TASK_LINE_RE = /^\s*[-*+]\s+\[.\]\s/;
const TASK_EMOJI = ['📅', '⏳', '🛫', '✅', '➕', '🔁', '⏫', '🔼', '🔽', '🔺', '⏬', '❌'];
// `<% tp.x %>`, `<%* code %>`, `<%- x -%>`: whitespace after the opening token
// and no control characters inside, so binary noise that happens to contain
// `<%` and `%>` is not counted.
const TEMPLATER_RE = /<%[-_*+]?\s[^\u0000-\u0008\u000e-\u001f]{0,2000}?[-_]?%>/g;
const CALLOUT_RE = /^\s*>\s*\[![\w-]+\]/;
const BLOCK_ID_RE = /\s\^[A-Za-z0-9_-]+\s*$/;

/**
 * True when "text" is really binary that was decoded as UTF-8 — a PDF or image
 * saved with a `.md` extension. Such files would otherwise produce nonsense
 * matches (random bytes contain `#x` and `<%…%>` sooner or later).
 */
export function isLikelyBinaryText(content: string): boolean {
  if (!content) return false;
  if (content.includes('\u0000')) return true;
  const replacement = content.match(/�/g)?.length ?? 0;
  // eslint-disable-next-line no-control-regex
  const control = content.match(/[\u0001-\u0008\u000e-\u001f]/g)?.length ?? 0;
  const noise = replacement + control;
  return noise > 20 && noise / content.length > 0.01;
}

export type DialectCounts = Partial<Record<DialectId, number>>;

/**
 * Count each dialect's occurrences in one file. Only non-zero entries are
 * returned. `.canvas` files are counted by the aggregator, not here.
 */
export function countDialects(content: string, path: string): DialectCounts {
  const counts: DialectCounts = {};
  const add = (id: DialectId, n: number) => { if (n > 0) counts[id] = (counts[id] ?? 0) + n; };

  const { frontmatter, fences, body } = scanStructure(content);
  const bodyText = body.join('\n');

  const links = parseWikiLinks(content);
  add('wikilink', links.filter((l) => !l.isEmbed).length);
  add('embed', links.filter((l) => l.isEmbed).length);
  add('tag', parseInlineTags(bodyText).length);
  add('callout', body.filter((l) => CALLOUT_RE.test(l)).length);
  add('block-id', body.filter((l) => BLOCK_ID_RE.test(l)).length);

  let fields = 0;
  for (const line of body) {
    if (LINE_FIELD_RE.test(line)) fields += 1;
    fields += line.match(BRACKET_FIELD_RE)?.length ?? 0;
  }
  add('dataview-inline-field', fields);

  add('dataview-query', fences.filter((f) => f === 'dataview').length);
  add('dataviewjs', fences.filter((f) => f === 'dataviewjs').length);
  add('tasks-query', fences.filter((f) => f === 'tasks').length);
  add('admonition', fences.filter((f) => f.startsWith('ad-')).length);

  add('tasks-metadata', body.filter((l) => TASK_LINE_RE.test(l) && TASK_EMOJI.some((e) => l.includes(e))).length);
  add('templater', bodyText.match(TEMPLATER_RE)?.length ?? 0);

  if (/^kanban-plugin:/m.test(frontmatter)) add('kanban', 1);
  if (/^excalidraw-plugin:/m.test(frontmatter) || /\.excalidraw\.md$/i.test(path)) add('excalidraw', 1);

  return counts;
}
