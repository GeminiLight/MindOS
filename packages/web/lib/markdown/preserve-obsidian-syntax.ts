/**
 * Undo the escapes the WYSIWYG editor adds to Obsidian syntax on save.
 *
 * Crepe/Milkdown re-serialises the whole note on every edit, and its markdown
 * writer escapes anything that *could* be read as CommonMark syntax:
 * `[[Target]]` becomes `\[\[Target]]`, `> [!note]` becomes `> \[!note]`, a tag
 * at line start `#project` becomes `\#project`. Each of those is a broken link,
 * callout or tag — for Obsidian and for MindOS's own parsers, which correctly
 * treat escaped syntax as literal text. Editing one sentence would silently
 * break every link in the note.
 *
 * The rule is "the original note wins": an escape is undone only when that
 * exact escaped text did not already exist in the note as loaded. So a user who
 * deliberately wrote `\[\[literal]]` keeps it, while escapes the editor
 * introduced are reverted. Fenced code and inline code are never touched.
 *
 * Every pattern restored here is inert CommonMark — `[[x]]`, `[!note]` and
 * `#tag` (no space) are plain text to a CommonMark reader — so undoing the
 * escape cannot change how other markdown tools render the note.
 */

type CodeRange = { start: number; end: number };

/** Inline code spans in a line, as offset ranges. */
function inlineCodeRanges(line: string): CodeRange[] {
  const ranges: CodeRange[] = [];
  const re = /(`+)[^`]*?\1/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line)) !== null) ranges.push({ start: match.index, end: match.index + match[0].length });
  return ranges;
}

function insideCode(offset: number, ranges: readonly CodeRange[]): boolean {
  return ranges.some((range) => offset >= range.start && offset < range.end);
}

/** Drop markdown backslash escapes inside a restored link target or alias. */
function unescapeInner(text: string): string {
  return text.replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, '$1');
}

// `\[\[target]]`, optionally an embed, with either closing form the writer uses.
// The target may not end in a backslash so `\]\]` is read as the closing pair.
const ESCAPED_WIKILINK = /(!?)\\\[\\\[([^\]\n]*?[^\]\n\\])(?:\\?\]){2}/g;
// `> \[!type]` at the start of a (possibly nested) blockquote line.
const ESCAPED_CALLOUT = /^((?:[ \t]*>)+[ \t]*)\\\[!([\w-]+)\\?\]/;
// `\#tag` at line start, after list markers or quote markers. A tag character
// must follow, so an escaped heading `\# Title` is left alone.
const ESCAPED_LINE_TAG = /^((?:[ \t]*(?:>|[-*+]|\d+[.)])[ \t]+|[ \t]*>[ \t]*)*[ \t]*)\\#(?=[\p{L}\p{N}_])/u;

function restoreLine(line: string, original: string): string {
  if (!line.includes('\\')) return line;
  const code = inlineCodeRanges(line);
  const keep = (escaped: string, offset: number) => insideCode(offset, code) || original.includes(escaped);

  let out = line.replace(ESCAPED_WIKILINK, (match, bang: string, inner: string, offset: number) => (
    keep(match, offset) ? match : `${bang}[[${unescapeInner(inner)}]]`
  ));

  out = out.replace(ESCAPED_CALLOUT, (match, prefix: string, type: string) => (
    keep(match, 0) ? match : `${prefix}[!${type}]`
  ));

  const tag = ESCAPED_LINE_TAG.exec(out);
  if (tag) {
    const offset = tag[1]!.length;
    // Compare against the original with the escaped tag word, not just `\#`.
    const word = out.slice(offset).match(/^\\#[\p{L}\p{N}_/-]+/u)?.[0] ?? '\\#';
    if (!keep(word, offset)) out = `${out.slice(0, offset)}${out.slice(offset + 1)}`;
  }

  return out;
}

/**
 * Restore Obsidian syntax in `serialized` (what the editor produced), using
 * `original` (the note as loaded) to keep escapes the author wrote on purpose.
 */
export function restoreObsidianSyntax(serialized: string, original: string): string {
  if (!serialized.includes('\\')) return serialized;

  const lines = serialized.split('\n');
  let fence: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker && marker.startsWith(fence[0]!) && marker.length >= fence.length) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    lines[i] = restoreLine(line, original);
  }

  return lines.join('\n');
}
