import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_CONTEXT_MAX_CHARS, readAgentContext, renderAgentContext } from './agent-context.js';

const TEMPLATES = resolve(__dirname, '../../../../../templates/skill-rules');
const template = (lang: 'en' | 'zh') => readFileSync(join(TEMPLATES, lang, 'user-rules.md'), 'utf-8');

describe('agent context from user preferences', () => {
  describe('templates and examples are not rules', () => {
    it.each(['en', 'zh'] as const)('renders nothing for an untouched %s template', (lang) => {
      // The templates ship example rules inside HTML comments. Injecting those
      // into every agent session would teach agents rules the user never set.
      expect(renderAgentContext(template(lang))).toBe('');
    });

    it('renders nothing for an empty or whitespace-only file', () => {
      expect(renderAgentContext('')).toBe('');
      expect(renderAgentContext('  \n\n\t')).toBe('');
    });

    it('ignores a multi-line comment that contains headings and bullets', () => {
      const text = ['## Preferences', '<!--', '### Example', '- not a rule', '-->', ''].join('\n');
      expect(renderAgentContext(text)).toBe('');
    });
  });

  describe('real rules', () => {
    it('lists an approved agreement without its date or marker', () => {
      const text = [
        '# User Skill Rules',
        '<!-- auto-confirm-all: false -->',
        '',
        '## Preferences',
        '',
        '### Echo agreements',
        '- 默认就跑一次吧 — _2026-11-10_ <!-- echo-card:echo-card-5aa5fe59b2de -->',
        '',
      ].join('\n');

      const context = renderAgentContext(text);

      expect(context).toContain('- 默认就跑一次吧');
      expect(context).not.toContain('2026-11-10');
      expect(context).not.toContain('echo-card');
      expect(context).not.toContain('<!--');
    });

    it('keeps rules the user wrote by hand in the zh template, under their category', () => {
      const text = template('zh').replace(
        '## 抑制',
        ['### 回复语言', '- 回复我时用中文，代码注释保持英文', '', '## 抑制'].join('\n'),
      );

      const context = renderAgentContext(text);

      expect(context).toContain('回复语言');
      expect(context).toContain('- 回复我时用中文，代码注释保持英文');
      expect(context).not.toContain('新笔记默认放收件箱'); // still only an example
    });

    it('separates suppressions from preferences so agents know they are prohibitions', () => {
      const text = [
        '## Preferences',
        '### Workflow',
        '- Run the tests once by default',
        '## Suppressed',
        '### Disabled "experience capture" proposal',
        '- Status: disabled',
      ].join('\n');

      const context = renderAgentContext(text);

      expect(context.indexOf('Run the tests once')).toBeLessThan(context.indexOf('experience capture'));
      expect(context).toMatch(/do not (offer|propose)/i);
    });

    it('opens with a line that says where the rules come from and how binding they are', () => {
      const context = renderAgentContext('## Preferences\n- rule one\n', { sourcePath: '/home/u/mind/.mindos/user-preferences.md' });

      expect(context.split('\n')[0]).toMatch(/MindOS/);
      expect(context).toContain('/home/u/mind/.mindos/user-preferences.md');
    });

    it('keeps plain paragraphs out — only headings and list items are rules', () => {
      const context = renderAgentContext('## Preferences\nSome note the user typed.\n- the actual rule\n');

      expect(context).toContain('- the actual rule');
      expect(context).not.toContain('Some note the user typed');
    });
  });

  describe('size', () => {
    it('stays within the budget both agents give a session-start hook', () => {
      const rules = Array.from({ length: 500 }, (_, i) => `- rule number ${i} ${'x'.repeat(40)}`).join('\n');
      const context = renderAgentContext(`## Preferences\n${rules}\n`, { sourcePath: '/p/user-preferences.md' });

      expect(context.length).toBeLessThanOrEqual(AGENT_CONTEXT_MAX_CHARS);
      expect(context).toMatch(/more in \/p\/user-preferences\.md/);
    });

    it('never cuts a rule in half', () => {
      const rules = Array.from({ length: 500 }, (_, i) => `- rule-${i}-end`).join('\n');
      const lines = renderAgentContext(`## Preferences\n${rules}\n`).split('\n').filter((line) => line.startsWith('- '));

      expect(lines.every((line) => /^- rule-\d+-end$/.test(line))).toBe(true);
    });
  });

  describe('reading from a mind root', () => {
    let root: string;
    beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'mindos-agent-context-')); });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('returns nothing when the preferences file does not exist', () => {
      expect(readAgentContext(root)).toBe('');
    });

    it('returns nothing when the mind root itself does not exist', () => {
      expect(readAgentContext(join(root, 'missing'))).toBe('');
    });

    it('reads the file under .mindos and names it as the source', () => {
      mkdirSync(join(root, '.mindos'), { recursive: true });
      writeFileSync(join(root, '.mindos', 'user-preferences.md'), '## Preferences\n- 默认就跑一次吧\n');

      const context = readAgentContext(root);

      expect(context).toContain('- 默认就跑一次吧');
      expect(context).toContain(join(root, '.mindos', 'user-preferences.md'));
    });
  });
});
