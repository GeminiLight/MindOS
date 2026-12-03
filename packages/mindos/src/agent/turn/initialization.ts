import type { MindosAgentInitializationContext } from '../prompt/context-prompt.js';
import { truncate } from '../tool/kb-tools.js';
import { dirnameOfMindosPath } from './index.js';

/**
 * The context the built-in agent starts every turn with: the mindos skill and
 * its write supplement, the user's preferences (.mindos/user-preferences.md),
 * and the knowledge base's root and current-folder INSTRUCTION / README /
 * CONFIG. Shared by every host (Web, the Product Server) so they all hand the
 * agent the same rules; the host only supplies file and skill access.
 */

export type MindosInitializationHost = {
  /** A knowledge-base file's text; throws when it cannot be read. */
  readKnowledgeFile(path: string): string;
  /** A file inside an installed skill (e.g. 'mindos', 'SKILL.md'), or null when not found. */
  readSkillFile(skill: string, relativePath: string): string | null;
};

const MAX_CHARS = 20_000;
/** Secondary files with ≤10 chars are usually empty or a bare heading; not worth the tokens. */
const MIN_USEFUL_CONTENT_LENGTH = 10;

type Read = { ok: true; content: string; truncated: boolean } | { ok: false; error: string };

function bounded(raw: string): Read {
  return raw.length > MAX_CHARS ? { ok: true, content: truncate(raw), truncated: true } : { ok: true, content: raw, truncated: false };
}

function readKnowledge(host: MindosInitializationHost, path: string): Read {
  try {
    return bounded(host.readKnowledgeFile(path));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function readSkill(host: MindosInitializationHost, skill: string, relativePath: string): Read {
  const raw = host.readSkillFile(skill, relativePath);
  return raw === null ? { ok: false, error: `Skill file not found: ${skill}/${relativePath}` } : bounded(raw);
}

function useful(read: Read): read is Read & { ok: true } {
  return read.ok && read.content.trim().length > MIN_USEFUL_CONTENT_LENGTH;
}

/** CONFIG.json without its UI-only sections (uiSchema, keySpecs), which the agent never uses. */
function agentConfigJson(content: string): string {
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    delete parsed.uiSchema;
    delete parsed.keySpecs;
    return JSON.stringify(parsed, null, 2);
  } catch {
    return content;
  }
}

export function buildMindosAgentInitialization(
  host: MindosInitializationHost,
  input: { currentFile?: string; language: 'en' | 'zh' },
): Required<MindosAgentInitializationContext> {
  const skillName = input.language === 'zh' ? 'mindos-zh' : 'mindos';
  const skill = readSkill(host, skillName, 'SKILL.md');
  const skillWrite = readSkill(host, skillName, 'references/write-supplement.md');
  const preferences = readKnowledge(host, '.mindos/user-preferences.md');
  const instruction = readKnowledge(host, 'INSTRUCTION.md');
  const configJson = readKnowledge(host, 'CONFIG.json');
  const index = readKnowledge(host, 'README.md');
  const targetDir = dirnameOfMindosPath(input.currentFile);
  const target = targetDir
    ? {
      readme: readKnowledge(host, `${targetDir}/README.md`),
      instruction: readKnowledge(host, `${targetDir}/INSTRUCTION.md`),
      configJson: readKnowledge(host, `${targetDir}/CONFIG.json`),
    }
    : null;

  const initFailures: string[] = [];
  const truncationWarnings: string[] = [];
  const track = (read: Read, label: string, required: boolean) => {
    if (!read.ok) {
      if (required) initFailures.push(`${label}: failed (${read.error})`);
    } else if (read.truncated) {
      truncationWarnings.push(`${label} was truncated`);
    }
  };
  track(skill, 'skill.mindos', true);
  track(skillWrite, 'skill.mindos-write-supplement', true);
  if (preferences.ok && preferences.truncated) truncationWarnings.push('.mindos/user-preferences.md was truncated');
  track(instruction, 'bootstrap.instruction', true);
  if (useful(index)) track(index, 'bootstrap.index', false);
  track(configJson, 'bootstrap.config_json', true);
  if (target) {
    if (useful(target.readme)) track(target.readme, 'bootstrap.target_readme', false);
    if (useful(target.instruction)) track(target.instruction, 'bootstrap.target_instruction', false);
    if (useful(target.configJson)) track(target.configJson, 'bootstrap.target_config_json', false);
  }

  const blocks: string[] = [];
  const skillParts = [skill, skillWrite].flatMap((read) => (read.ok ? [read.content] : []));
  if (skillParts.length > 0) blocks.push(`## mindos_skill_md\n\n${skillParts.join('\n\n---\n\n')}`);
  // Truncated preferences are left out: half a rule set is worse than none.
  if (preferences.ok && !preferences.truncated && preferences.content.trim()) {
    blocks.push(`## user_skill_rules\n\nUser personalization preferences (.mindos/user-preferences.md):\n\n${preferences.content}`);
  }
  if (instruction.ok) blocks.push(`## bootstrap_instruction\n\n${instruction.content}`);
  if (useful(index)) blocks.push(`## bootstrap_index\n\n${index.content}`);
  if (configJson.ok) blocks.push(`## bootstrap_config_json\n\n${agentConfigJson(configJson.content)}`);
  if (target && useful(target.readme)) blocks.push(`## bootstrap_target_readme\n\n${target.readme.content}`);
  if (target && useful(target.instruction)) blocks.push(`## bootstrap_target_instruction\n\n${target.instruction.content}`);
  if (target && useful(target.configJson)) blocks.push(`## bootstrap_target_config_json\n\n${target.configJson.content}`);

  return { targetDir, initFailures, truncationWarnings, initContextBlocks: blocks };
}
