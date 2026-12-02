import { mindosSelectedSkillNames, type MindosSelectedSkill } from '../selected-skills.js';

/**
 * Codex invokes a skill with `$name`. Rewrite `/name` (how MindOS and Claude
 * spell it) to `$name`, and prefix any selected skill the prompt does not
 * mention yet, so a skill picked in the MindOS UI reaches Codex the same way a
 * typed one does.
 */
export function renderCodexTextWithSkillMarkers(
  prompt: string,
  selectedSkills: MindosSelectedSkill[] | undefined,
): string {
  const skillNames = mindosSelectedSkillNames(selectedSkills);
  if (skillNames.length === 0) return prompt;

  let text = prompt;
  for (const skillName of skillNames) {
    text = text.replace(
      new RegExp(`(^|\\s)/${escapeRegExp(skillName)}(?=\\s|$)`, 'g'),
      (_match, prefix: string) => `${prefix}$${skillName}`,
    );
  }

  const missingMarkers = skillNames.filter((skillName) => (
    !new RegExp(`(^|\\s)\\$${escapeRegExp(skillName)}(?=\\s|$)`).test(text)
  ));
  if (missingMarkers.length === 0) return text;

  return [
    missingMarkers.map((skillName) => `$${skillName}`).join(' '),
    text.trim(),
  ].filter(Boolean).join('\n\n');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Claude Code invokes a skill as a leading `/name` command. Skills the user
 * already typed as a command are not repeated.
 */
export function withClaudeSkillCommands(prompt: string, selectedSkills: MindosSelectedSkill[] | undefined): string {
  const missing = mindosSelectedSkillNames(selectedSkills).filter((name) => (
    !new RegExp(`(^|\\s)/${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`).test(prompt)
  ));
  return missing.length > 0 ? `${missing.map((name) => `/${name}`).join(' ')} ${prompt}` : prompt;
}
