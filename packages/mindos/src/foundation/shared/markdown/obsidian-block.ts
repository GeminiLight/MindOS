/**
 * Obsidian's two block-level markers: callouts and block ids.
 *
 *  - A callout is a blockquote whose content starts with `[!type]`, optionally
 *    followed by a fold marker (`+` / `-`) and a title on the same line.
 *  - A block id is `^id` at the end of a block, separated by whitespace; it is
 *    the target of `[[note#^id]]`.
 *
 * Pure and browser-safe, like the other vault parsers. The reading view, the
 * WYSIWYG editor and the migration check-up all read these rules from here, so
 * they agree on what is a callout and what is a block id.
 */

const CALLOUT_MARKER_RE = /^\[!([\w-]+)\]([+-]?)/;
const CALLOUT_LINE_PREFIX_RE = /^(?:[ \t]*>)+[ \t]*/;
const BLOCK_ID_RE = /\s\^([A-Za-z0-9_-]+)\s*$/;

export type CalloutFold = '' | '+' | '-';

export interface CalloutMarker {
  /** The marker as written, e.g. `[!Warning]-`. */
  raw: string;
  /** Lower-cased type, e.g. `warning`. */
  type: string;
  fold: CalloutFold;
  /** Rest of the first line, trimmed; empty when no title is written. */
  title: string;
}

/**
 * Parse a callout marker at the very start of `text` (blockquote content with
 * the `>` already removed). Returns null when `text` does not open a callout.
 */
export function parseCalloutMarker(text: string): CalloutMarker | null {
  const match = CALLOUT_MARKER_RE.exec(text);
  if (!match) return null;
  const rest = text.slice(match[0].length);
  const newline = rest.indexOf('\n');
  return {
    raw: match[0],
    type: match[1]!.toLowerCase(),
    fold: (match[2] ?? '') as CalloutFold,
    title: (newline === -1 ? rest : rest.slice(0, newline)).trim(),
  };
}

/** True for a source line such as `> [!note] Title`, at any quote depth. */
export function isCalloutLine(line: string): boolean {
  const prefix = CALLOUT_LINE_PREFIX_RE.exec(line);
  return prefix !== null && CALLOUT_MARKER_RE.test(line.slice(prefix[0].length));
}

export interface TrailingBlockId {
  id: string;
  /** Index of the `^`; the whitespace separating it sits at `index - 1`. */
  index: number;
}

/** Find a block id at the end of `text`, or null when there is none. */
export function parseTrailingBlockId(text: string): TrailingBlockId | null {
  const match = BLOCK_ID_RE.exec(text);
  return match ? { id: match[1]!, index: match.index + 1 } : null;
}

/** True when a source line ends in a block id. */
export function isBlockIdLine(line: string): boolean {
  return BLOCK_ID_RE.test(line);
}
