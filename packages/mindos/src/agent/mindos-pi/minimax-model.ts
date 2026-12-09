/** Compatibility for releases newer than the pinned Pi catalog. */
export function applyMiniMaxModelCompatibility<T extends Record<string, unknown>>(model: T, provider: string): T {
  const m4 = model.id === 'MiniMax-M4';
  const flash = model.id === 'MiniMax-M3.1-Flash';
  const native = (provider === 'minimax' || provider === 'minimax-cn')
    && (m4 || flash || model.id === 'MiniMax-M3');
  if (!native) {
    const openRouterFlash = provider === 'openrouter'
      && (model.id === 'minimax/minimax-m3.1-flash' || model.id === 'minimax/minimax-m3.1-flash:free')
      && typeof model.baseUrl === 'string' && model.baseUrl.replace(/\/+$/, '') === 'https://openrouter.ai/api/v1';
    return openRouterFlash
      ? { ...model, reasoning: true, thinkingLevelMap: { off: null, minimal: 'low' } }
      : model;
  }
  return {
    ...model,
    contextWindow: 1_000_000,
    ...(flash ? { maxTokens: 524_288 } : {}),
    ...(m4 ? { maxTokens: 262_144, input: ['text', 'image'] } : {}),
    reasoning: true,
    compat: {
      ...(model.compat && typeof model.compat === 'object' ? model.compat : {}),
      forceAdaptiveThinking: true,
      allowEmptySignature: true,
    },
    thinkingLevelMap: {
      ...(m4 || flash ? { off: null } : {}),
      minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    },
  };
}
