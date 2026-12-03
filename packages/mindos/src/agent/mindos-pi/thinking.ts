export const MINDOS_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

export type MindosThinkingLevel = typeof MINDOS_THINKING_LEVELS[number];

export type MindosThinkingConfig = {
  thinkingLevel?: MindosThinkingLevel;
  /** @deprecated Kept for config/request compatibility. Prefer thinkingLevel. */
  enableThinking?: boolean;
  /** @deprecated Provider-specific legacy token budget. */
  thinkingBudget?: number;
};

export function isMindosThinkingLevel(value: unknown): value is MindosThinkingLevel {
  return typeof value === 'string'
    && (MINDOS_THINKING_LEVELS as readonly string[]).includes(value);
}

export function resolveRequestedMindosThinkingLevel(
  config: MindosThinkingConfig | undefined,
): MindosThinkingLevel {
  if (config?.thinkingLevel) return config.thinkingLevel;
  if (config?.enableThinking === true) return 'medium';
  return 'off';
}

export function resolveMindosThinkingLevel(
  config: MindosThinkingConfig | undefined,
  model: unknown,
  clampThinkingLevel: (model: unknown, level: MindosThinkingLevel) => MindosThinkingLevel,
): MindosThinkingLevel {
  return clampThinkingLevel(model, resolveRequestedMindosThinkingLevel(config));
}

/**
 * Nearest level a model supports, given the level list the caller already
 * has (the settings picker): the requested one, else the next stronger, else
 * the next weaker, else `off`.
 */
export function clampMindosThinkingLevel(
  requested: MindosThinkingLevel,
  supported: readonly MindosThinkingLevel[],
): MindosThinkingLevel {
  if (supported.includes(requested)) return requested;
  const requestedIndex = MINDOS_THINKING_LEVELS.indexOf(requested);
  for (let index = requestedIndex; index < MINDOS_THINKING_LEVELS.length; index += 1) {
    const candidate = MINDOS_THINKING_LEVELS[index]!;
    if (supported.includes(candidate)) return candidate;
  }
  for (let index = requestedIndex - 1; index >= 0; index -= 1) {
    const candidate = MINDOS_THINKING_LEVELS[index]!;
    if (supported.includes(candidate)) return candidate;
  }
  return 'off';
}
