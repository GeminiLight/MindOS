import { describe, expect, it } from 'vitest';
import { truncate } from '@/lib/agent/tools';
import { buildMindosAgentInitialization } from '@geminilight/mindos/agent/turn';

/**
 * Equivalence check for moving the agent's initialization context into core:
 * the legacy Web block (copied verbatim from turn-runner.ts before the move)
 * and core's buildMindosAgentInitialization must produce the same blocks,
 * failures and warnings for the same files.
 */

type R = { ok: boolean; content: string; truncated: boolean; error?: string };

function legacy(files: Record<string, string>, skill: R, skillWrite: R, currentFile?: string) {
  const readKnowledgeFile = (filePath: string): R => {
    if (!(filePath in files)) return { ok: false, content: '', truncated: false, error: `ENOENT: ${filePath}` };
    const raw = files[filePath]!;
    return raw.length > 20_000 ? { ok: true, content: truncate(raw), truncated: true } : { ok: true, content: raw, truncated: false };
  };
  const dirnameOf = (p?: string) => { if (!p) return null; const n = p.replace(/\\/g, '/'); const i = n.lastIndexOf('/'); return i <= 0 ? null : n.slice(0, i); };
    const userSkillRules = readKnowledgeFile('.mindos/user-preferences.md');

    const targetDir = dirnameOf(currentFile);
    const bootstrap = {
      instruction: readKnowledgeFile('INSTRUCTION.md'),
      config_json: readKnowledgeFile('CONFIG.json'),
      // Lazy-loaded: only read if the file exists and has content.
      // README.md is often empty/boilerplate and wastes tokens.
      index: null as ReturnType<typeof readKnowledgeFile> | null,
      target_readme: null as ReturnType<typeof readKnowledgeFile> | null,
      target_instruction: null as ReturnType<typeof readKnowledgeFile> | null,
      target_config_json: null as ReturnType<typeof readKnowledgeFile> | null,
    };

    // Only load secondary bootstrap files if they have meaningful content.
    // Files with ≤10 chars are typically empty or just a heading — not worth
    // injecting into the prompt (saves ~200-500 tokens per empty file).
    const MIN_USEFUL_CONTENT_LENGTH = 10;

    const indexResult = readKnowledgeFile('README.md');
    if (indexResult.ok && indexResult.content.trim().length > MIN_USEFUL_CONTENT_LENGTH) bootstrap.index = indexResult;

    if (targetDir) {
      const tr = readKnowledgeFile(`${targetDir}/README.md`);
      if (tr.ok && tr.content.trim().length > MIN_USEFUL_CONTENT_LENGTH) bootstrap.target_readme = tr;
      const ti = readKnowledgeFile(`${targetDir}/INSTRUCTION.md`);
      if (ti.ok && ti.content.trim().length > MIN_USEFUL_CONTENT_LENGTH) bootstrap.target_instruction = ti;
      const tc = readKnowledgeFile(`${targetDir}/CONFIG.json`);
      if (tc.ok && tc.content.trim().length > MIN_USEFUL_CONTENT_LENGTH) bootstrap.target_config_json = tc;
    }

    const initFailures: string[] = [];
    const truncationWarnings: string[] = [];
    if (!skill.ok) initFailures.push(`skill.mindos: failed (${skill.error})`);
    if (skill.ok && skill.truncated) truncationWarnings.push('skill.mindos was truncated');
    if (!skillWrite.ok) initFailures.push(`skill.mindos-write-supplement: failed (${skillWrite.error})`);
    if (skillWrite.ok && skillWrite.truncated) truncationWarnings.push('skill.mindos-write-supplement was truncated');
    if (userSkillRules.ok && userSkillRules.truncated) truncationWarnings.push('.mindos/user-preferences.md was truncated');
    if (!bootstrap.instruction.ok) initFailures.push(`bootstrap.instruction: failed (${bootstrap.instruction.error})`);
    if (bootstrap.instruction.ok && bootstrap.instruction.truncated) truncationWarnings.push('bootstrap.instruction was truncated');
    if (bootstrap.index?.ok && bootstrap.index.truncated) truncationWarnings.push('bootstrap.index was truncated');
    if (!bootstrap.config_json.ok) initFailures.push(`bootstrap.config_json: failed (${bootstrap.config_json.error})`);
    if (bootstrap.config_json.ok && bootstrap.config_json.truncated) truncationWarnings.push('bootstrap.config_json was truncated');
    if (bootstrap.target_readme?.ok && bootstrap.target_readme.truncated) truncationWarnings.push('bootstrap.target_readme was truncated');
    if (bootstrap.target_instruction?.ok && bootstrap.target_instruction.truncated) truncationWarnings.push('bootstrap.target_instruction was truncated');
    if (bootstrap.target_config_json?.ok && bootstrap.target_config_json.truncated) truncationWarnings.push('bootstrap.target_config_json was truncated');

    const initContextBlocks: string[] = [];
    const skillParts: string[] = [];
    if (skill.ok) skillParts.push(skill.content);
    if (skillWrite.ok) skillParts.push(skillWrite.content);
    if (skillParts.length > 0) {
      initContextBlocks.push(`## mindos_skill_md\n\n${skillParts.join('\n\n---\n\n')}`);
    }
    if (userSkillRules.ok && !userSkillRules.truncated && userSkillRules.content.trim()) {
      initContextBlocks.push(`## user_skill_rules\n\nUser personalization preferences (.mindos/user-preferences.md):\n\n${userSkillRules.content}`);
    }
    if (bootstrap.instruction.ok) initContextBlocks.push(`## bootstrap_instruction\n\n${bootstrap.instruction.content}`);
    if (bootstrap.index?.ok) initContextBlocks.push(`## bootstrap_index\n\n${bootstrap.index.content}`);
    if (bootstrap.config_json.ok) {
      // Strip UI-only sections (uiSchema, keySpecs) — they are consumed exclusively
      // by the frontend renderer and add ~1,120 tokens of noise the agent never uses.
      let configContent = bootstrap.config_json.content;
      try {
        const parsed = JSON.parse(configContent);
        delete parsed.uiSchema;
        delete parsed.keySpecs;
        configContent = JSON.stringify(parsed, null, 2);
      } catch { /* keep original if parse fails */ }
      initContextBlocks.push(`## bootstrap_config_json\n\n${configContent}`);
    }
    if (bootstrap.target_readme?.ok) initContextBlocks.push(`## bootstrap_target_readme\n\n${bootstrap.target_readme.content}`);
    if (bootstrap.target_instruction?.ok) initContextBlocks.push(`## bootstrap_target_instruction\n\n${bootstrap.target_instruction.content}`);
    if (bootstrap.target_config_json?.ok) initContextBlocks.push(`## bootstrap_target_config_json\n\n${bootstrap.target_config_json.content}`);


  return { targetDir, initFailures, truncationWarnings, initContextBlocks };
}

const big = 'y'.repeat(30_000);
const CASES: Array<[string, Record<string, string>, string | undefined]> = [
  ['a full knowledge base', {
    'INSTRUCTION.md': '# Root rules for the whole base', 'CONFIG.json': JSON.stringify({ a: 1, uiSchema: {}, keySpecs: [] }),
    'README.md': '# The index of the base', '.mindos/user-preferences.md': '- short notes please',
    'P/README.md': '# Folder readme is long enough', 'P/INSTRUCTION.md': 'tiny', 'P/CONFIG.json': '{"folder": true}',
  }, 'P/note.md'],
  ['an empty one', {}, undefined],
  ['oversized files', { 'INSTRUCTION.md': big, 'CONFIG.json': 'not json', 'README.md': big, '.mindos/user-preferences.md': big }, 'root.md'],
];

describe('agent initialization: core matches the legacy Web block', () => {
  it.each(CASES)('%s', (_name, files, currentFile) => {
    const skills: Record<string, string> = { 'SKILL.md': 'SKILL', 'references/write-supplement.md': 'WRITE' };
    const asR = (raw: string | undefined): R => (raw === undefined
      ? { ok: false, content: '', truncated: false, error: 'missing' }
      : raw.length > 20_000 ? { ok: true, content: truncate(raw), truncated: true } : { ok: true, content: raw, truncated: false });
    const expected = legacy(files, asR(skills['SKILL.md']), asR(skills['references/write-supplement.md']), currentFile);
    const actual = buildMindosAgentInitialization({
      readKnowledgeFile: (p) => { if (!(p in files)) throw new Error(`ENOENT: ${p}`); return files[p]!; },
      readSkillFile: (_skill, rel) => skills[rel] ?? null,
    }, { currentFile, language: 'en' });
    expect(actual).toEqual(expected);
  });
});
