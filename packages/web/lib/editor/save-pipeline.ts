/**
 * What the WYSIWYG editor writes to disk, given what Crepe serialised.
 *
 * Shared by `WysiwygEditor` and the editor tests, so tests check the exact
 * pipeline users get:
 *
 *  1. `twemojiToNative` — the editor renders emoji as images; store text.
 *  2. `restoreObsidianSyntax` — safety net for Obsidian syntax the editor did
 *     not parse into nodes (e.g. pasted plain text), which it would escape.
 *  3. `reconcileMarkdown` — keep the original source for every block the user
 *     did not change, so a one-word edit is a one-line diff.
 *
 * `original` is the note body as loaded into the editor.
 */

import { restoreObsidianSyntax } from '@/lib/markdown/preserve-obsidian-syntax';
import { twemojiToNative } from '@/lib/twemoji';
import { reconcileMarkdown } from './minimal-diff';

export function editorMarkdownForSave(serialized: string, original: string): string {
  return reconcileMarkdown(original, restoreObsidianSyntax(twemojiToNative(serialized), original));
}
