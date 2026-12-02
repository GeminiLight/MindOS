import { join } from 'node:path';
import { readUserPreferences, USER_PREFERENCES_PATH } from './index.js';

/**
 * The user's approved rules, shaped for a coding agent's session-start hook.
 *
 * Claude Code and Codex both run a SessionStart command and add its stdout to
 * the model's context. That is how a rule learned from a Codex session reaches
 * the next Codex session without MindOS copying text into AGENTS.md or
 * CLAUDE.md: there is one copy, in the knowledge base, read fresh each time.
 *
 * Only headings and list items count. The shipped templates keep their example
 * rules inside HTML comments, so comments are removed first — otherwise every
 * agent would be told "new notes go to the inbox" by a user who never said it.
 */

/**
 * Codex moves additionalContext beyond about 2,500 tokens out to a file and
 * shows the model a preview; Claude Code does the same past 10,000 characters.
 * Rules are mostly CJK, close to a token per character, so stay well under.
 */
export const AGENT_CONTEXT_MAX_CHARS = 2_000;

export type RenderAgentContextOptions = {
  /** Shown to the agent so it can tell the user where to change a rule. */
  sourcePath?: string;
  maxChars?: number;
};

type Section = 'rules' | 'suppressed';
type Item = { section: Section; category?: string; text: string };

const PREFERENCE_HEADINGS = new Set(['preferences', '偏好']);
const SUPPRESSED_HEADINGS = new Set(['suppressed', 'suppressed hooks', '抑制']);
const DATE_SUFFIX = /\s+—\s+_\d{4}-\d{2}-\d{2}_\s*$/;

export function renderAgentContext(text: string, options: RenderAgentContextOptions = {}): string {
  const items = parseItems(text);
  if (items.length === 0) return '';

  const maxChars = options.maxChars ?? AGENT_CONTEXT_MAX_CHARS;
  const source = options.sourcePath ? ` (from ${options.sourcePath})` : '';
  const header = `MindOS · standing rules this user approved${source}. Follow them in this session unless the user says otherwise.`;

  const blocks: Record<Section, string[]> = { rules: [], suppressed: [] };
  const lastCategory: Record<Section, string | undefined> = { rules: undefined, suppressed: undefined };
  const lines: string[] = [header];
  let used = header.length;
  let shown = 0;

  const order: Section[] = ['rules', 'suppressed'];
  const title: Record<Section, string> = {
    rules: '## Rules',
    suppressed: '## Do not offer these (the user turned them off)',
  };

  for (const section of order) {
    for (const item of items.filter((entry) => entry.section === section)) {
      const pending: string[] = [];
      if (blocks[section].length === 0) pending.push('', title[section]);
      if (item.category && item.category !== lastCategory[section]) pending.push(`### ${item.category}`);
      pending.push(`- ${item.text}`);

      const cost = pending.reduce((sum, line) => sum + line.length + 1, 0);
      // Reserve room for the footer so truncation never pushes us over the cap.
      if (used + cost > maxChars - 80) break;

      lines.push(...pending);
      blocks[section].push(item.text);
      lastCategory[section] = item.category;
      used += cost;
      shown += 1;
    }
  }

  const hidden = items.length - shown;
  if (hidden > 0) {
    lines.push('', `…and ${hidden} more${options.sourcePath ? ` in ${options.sourcePath}` : ''}.`);
  }
  return lines.join('\n');
}

/** Read and render `.mindos/user-preferences.md`; empty when there is nothing to say. */
export function readAgentContext(mindRoot: string, options: Omit<RenderAgentContextOptions, 'sourcePath'> = {}): string {
  const text = readUserPreferences(mindRoot);
  if (!text) return '';
  return renderAgentContext(text, { ...options, sourcePath: join(mindRoot, USER_PREFERENCES_PATH) });
}

function parseItems(text: string): Item[] {
  const withoutComments = text.replace(/<!--[\s\S]*?-->/g, '');
  const items: Item[] = [];
  let section: Section = 'rules';
  let category: string | undefined;

  for (const raw of withoutComments.split('\n')) {
    const line = raw.trim();
    if (!line) continue;

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1]!.length;
      const name = heading[2]!.trim();
      if (level === 1) continue;
      if (level === 2) {
        const key = name.toLowerCase();
        section = SUPPRESSED_HEADINGS.has(key) ? 'suppressed' : 'rules';
        category = PREFERENCE_HEADINGS.has(key) || SUPPRESSED_HEADINGS.has(key) ? undefined : name;
      } else {
        category = name;
      }
      continue;
    }

    const bullet = line.match(/^[-*+]\s+(.+)$/);
    if (!bullet) continue; // plain prose is commentary, not a rule
    const body = bullet[1]!.replace(DATE_SUFFIX, '').replace(/\s+/g, ' ').trim();
    if (body) items.push({ section, ...(category ? { category } : {}), text: body });
  }
  return items;
}
