import { describe, expect, it } from 'vitest';
import { buildMindosAgentInitialization, type MindosInitializationHost } from './initialization.js';

/**
 * Context the built-in agent gets at the start of every turn: the mindos skill
 * (and its write supplement), the user's preferences, and the knowledge base's
 * root and current-folder INSTRUCTION / README / CONFIG. One implementation
 * for every host; the Product Server used to send none of it.
 */

function host(files: Record<string, string>, skills: Record<string, string> = {}): MindosInitializationHost {
  return {
    readKnowledgeFile: (path) => (path in files ? files[path]! : (() => { throw new Error(`ENOENT: ${path}`); })()),
    readSkillFile: (skill, relPath) => skills[`${skill}/${relPath}`] ?? null,
  };
}

describe('buildMindosAgentInitialization', () => {
  it('assembles the skill, preferences and bootstrap files in a fixed order', () => {
    const init = buildMindosAgentInitialization(host({
      'INSTRUCTION.md': '# Root rules',
      'CONFIG.json': JSON.stringify({ title: 'KB', uiSchema: { big: true }, keySpecs: [1] }),
      'README.md': '# Index of everything here',
      '.mindos/user-preferences.md': '- Prefer short notes',
      'Projects/INSTRUCTION.md': '# Project folder rules',
      'Projects/README.md': 'tiny',
    }, {
      'mindos/SKILL.md': 'SKILL BODY',
      'mindos/references/write-supplement.md': 'WRITE RULES',
    }), { currentFile: 'Projects/plan.md', language: 'en' });

    expect(init.targetDir).toBe('Projects');
    expect(init.initFailures).toEqual([]);
    expect(init.initContextBlocks.map((block) => block.split('\n')[0])).toEqual([
      '## mindos_skill_md',
      '## user_skill_rules',
      '## bootstrap_instruction',
      '## bootstrap_index',
      '## bootstrap_config_json',
      '## bootstrap_target_instruction',
    ]);
    expect(init.initContextBlocks[0]).toBe('## mindos_skill_md\n\nSKILL BODY\n\n---\n\nWRITE RULES');
    // UI-only CONFIG sections are stripped; a ≤10-char README is skipped.
    expect(init.initContextBlocks[4]).not.toContain('uiSchema');
    expect(init.initContextBlocks.join()).not.toContain('bootstrap_target_readme');
  });

  it('uses the Chinese skill when the English one is disabled', () => {
    const init = buildMindosAgentInitialization(host({ 'INSTRUCTION.md': 'x', 'CONFIG.json': '{}' }, { 'mindos-zh/SKILL.md': '中文技能' }), { language: 'zh' });
    expect(init.initContextBlocks[0]).toContain('中文技能');
  });

  it('reports missing root files and skills as failures instead of throwing', () => {
    const init = buildMindosAgentInitialization(host({}), { language: 'en' });
    expect(init.initContextBlocks).toEqual([]);
    expect(init.initFailures).toEqual([
      expect.stringMatching(/^skill\.mindos: failed/),
      expect.stringMatching(/^skill\.mindos-write-supplement: failed/),
      expect.stringMatching(/^bootstrap\.instruction: failed \(ENOENT/),
      expect.stringMatching(/^bootstrap\.config_json: failed \(ENOENT/),
    ]);
  });

  it('truncates oversized files and says so, and drops truncated preferences', () => {
    const big = 'x'.repeat(25_000);
    const init = buildMindosAgentInitialization(host({ 'INSTRUCTION.md': big, 'CONFIG.json': '{}', '.mindos/user-preferences.md': big }), { language: 'en' });
    expect(init.truncationWarnings).toEqual(['.mindos/user-preferences.md was truncated', 'bootstrap.instruction was truncated']);
    expect(init.initContextBlocks.find((b) => b.startsWith('## bootstrap_instruction'))!.length).toBeLessThan(20_200);
    expect(init.initContextBlocks.some((b) => b.startsWith('## user_skill_rules'))).toBe(false);
  });
});
