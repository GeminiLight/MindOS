/**
 * Text edits on a knowledge file, shared by every host that changes one: the
 * HTTP file route (`handlers/file.ts`), the Web agent tools (`lib/fs`) and
 * unattended automations (`automations/standalone-kb-host.ts`). Pure string
 * in, string out; callers own reading, writing and change records.
 */

export type KnowledgeEditErrorCode = 'INVALID_RANGE' | 'HEADING_NOT_FOUND';

/** Carries `code` and `statusCode`, which the Web and Product Server error mappers both read. */
export class KnowledgeEditError extends Error {
  readonly statusCode: number;
  constructor(readonly code: KnowledgeEditErrorCode, message: string) {
    super(message);
    this.name = 'KnowledgeEditError';
    this.statusCode = code === 'HEADING_NOT_FOUND' ? 404 : 400;
  }
}

/** Insert `lines` after 0-based `afterIndex`; -1 inserts at the top. */
export function insertLinesInText(content: string, afterIndex: number, lines: string[]): string {
  const existing = content.split('\n');
  if (afterIndex >= existing.length) {
    throw new KnowledgeEditError('INVALID_RANGE', `Invalid after_index: ${afterIndex} >= total lines (${existing.length})`);
  }
  existing.splice(afterIndex < 0 ? 0 : afterIndex + 1, 0, ...lines);
  return existing.join('\n');
}

/** Replace lines `start`..`end` (0-based, inclusive). */
export function replaceLinesInText(content: string, start: number, end: number, lines: string[]): string {
  const existing = content.split('\n');
  if (start < 0 || end < 0) throw new KnowledgeEditError('INVALID_RANGE', 'Invalid line index: indices must be >= 0');
  if (start > end) throw new KnowledgeEditError('INVALID_RANGE', `Invalid range: start (${start}) > end (${end})`);
  if (start >= existing.length) {
    throw new KnowledgeEditError('INVALID_RANGE', `Invalid line index: start (${start}) >= total lines (${existing.length})`);
  }
  existing.splice(start, end - start + 1, ...lines);
  return existing.join('\n');
}

/** Index of the first line matching `heading`, with or without its leading `#` marks; -1 if absent. */
export function findMarkdownHeading(lines: string[], heading: string): number {
  const bare = heading.replace(/^#+\s*/, '');
  return lines.findIndex((line) => {
    const trimmed = line.trim();
    return trimmed === heading || trimmed.replace(/^#+\s*/, '') === bare;
  });
}

function requireHeading(lines: string[], heading: string): number {
  const index = findMarkdownHeading(lines, heading);
  if (index === -1) throw new KnowledgeEditError('HEADING_NOT_FOUND', `Heading not found: "${heading}"`);
  return index;
}

/** Insert `text` as a new paragraph under `heading`, after any blank lines that follow it. */
export function insertAfterHeadingInText(content: string, heading: string, text: string): string {
  const lines = content.split('\n');
  let insertAt = requireHeading(lines, heading) + 1;
  while (insertAt < lines.length && (lines[insertAt] ?? '').trim() === '') insertAt++;
  lines.splice(insertAt, 0, '', text);
  return lines.join('\n');
}

/** Replace the body of `heading`'s section, up to the next heading of the same or a higher level. */
export function replaceSectionInText(content: string, heading: string, text: string): string {
  const lines = content.split('\n');
  const index = requireHeading(lines, heading);
  const level = ((lines[index] ?? '').match(/^#+/) ?? [''])[0].length;
  let sectionEnd = lines.length - 1;
  for (let i = index + 1; i < lines.length; i++) {
    const next = /^(#+)\s/.exec(lines[i] ?? '')?.[1]?.length;
    if (next !== undefined && next <= level) {
      sectionEnd = i - 1;
      break;
    }
  }
  while (sectionEnd > index && (lines[sectionEnd] ?? '').trim() === '') sectionEnd--;
  lines.splice(index + 1, sectionEnd - index, '', text);
  return lines.join('\n');
}

/** What to put before appended content: nothing for an empty file or one already ending in a blank line, else a newline. */
export function appendSeparatorFor(existing: string): string {
  return existing.length === 0 || existing.endsWith('\n\n') ? '' : '\n';
}
