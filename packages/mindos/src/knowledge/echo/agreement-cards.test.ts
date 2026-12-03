import { describe, expect, it } from 'vitest';
import type { AiTaskRunnerLike } from './ai-task.js';
import {
  generateEchoCards,
  generateEchoCardsWithAi,
  readEchoCardsState,
  reviewEchoPromotionCard,
} from './card-generator.js';
import { mkdtempSync as __mkdtemp, rmSync as __rm } from 'node:fs';
import { tmpdir as __tmpdir } from 'node:os';
import { join as __join } from 'node:path';
import { afterEach as __afterEach, beforeEach as __beforeEach } from 'vitest';

// Web's per-test mind root (packages/web/__tests__/setup.ts), local to this ported suite.
let __root = '';
__beforeEach(() => { __root = __mkdtemp(__join(__tmpdir(), 'mindos-echo-test-')); });
__afterEach(() => { __rm(__root, { recursive: true, force: true }); });
const getTestMindRoot = () => __root;


describe('echo agreement cards in the promotion segment', () => {
  const now = new Date('2026-11-09T12:00:00.000Z');

  function correctionSession(id: string, minutesAgo: number, correction: string) {
    return {
      id,
      title: `${id} session`,
      createdAt: now.getTime() - (minutesAgo + 20) * 60_000,
      updatedAt: now.getTime() - minutesAgo * 60_000,
      defaultAgentRuntime: { name: 'Claude Code' },
      messages: [
        { role: 'assistant', content: 'Patch is ready.' },
        { role: 'user', content: correction },
      ],
    };
  }

  const repeatedCorrection = () => [
    correctionSession('agreement-a', 30, '说了多少次，不要使用 any 类型，把类型补上。'),
    correctionSession('agreement-b', 10, '可以，不过别用 any 类型，其他没问题。'),
  ];

  it('promotes a correction repeated across sessions into a reviewable agreement card', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: repeatedCorrection(),
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    const agreement = result.cards.find((card) => card.kind === 'agreement');
    expect(agreement).toBeDefined();
    expect(agreement?.segment).toBe('promotion');
    expect(agreement?.content).toContain('any');
    expect(agreement?.source.label).toContain('2');
    expect(agreement?.source.sessions).toHaveLength(2);
  });

  it('carries the quotes forward so the promotion review has grounded evidence', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: repeatedCorrection(),
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    const agreement = result.cards.find((card) => card.kind === 'agreement');
    const quotes = (agreement?.source.sessions ?? []).flatMap((session) => session.messageRefs ?? []);

    expect(quotes.length).toBeGreaterThanOrEqual(2);
    expect(quotes.every((ref) => ref.role === 'user' && ref.quote.length > 0)).toBe(true);
  });

  it('lists the agreement before the other promotion cards', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: repeatedCorrection(),
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    expect(result.cards[0]?.kind).toBe('agreement');
  });

  it('persists the agreement so a later read sees the same card id', () => {
    const root = getTestMindRoot();
    const first = generateEchoCards({
      mindRoot: root,
      segment: 'promotion',
      sessions: repeatedCorrection(),
      trigger: 'manual',
      locale: 'zh',
      now,
    });
    const stored = readEchoCardsState(root).cards.filter((card) => card.kind === 'agreement');

    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe(first.cards.find((card) => card.kind === 'agreement')?.id);
  });

  it('keeps the same id when the same correction is detected again', () => {
    const root = getTestMindRoot();
    const first = generateEchoCards({
      mindRoot: root, segment: 'promotion', sessions: repeatedCorrection(), trigger: 'manual', locale: 'zh', now,
    });
    const second = generateEchoCards({
      mindRoot: root,
      segment: 'promotion',
      sessions: repeatedCorrection(),
      trigger: 'manual',
      locale: 'zh',
      now: new Date(now.getTime() + 60_000),
    });

    const idOf = (result: typeof first) => result.cards.find((card) => card.kind === 'agreement')?.id;
    expect(idOf(second)).toBe(idOf(first));
    expect(readEchoCardsState(root).cards.filter((card) => card.kind === 'agreement')).toHaveLength(1);
  });

  it('produces no agreement when nothing was repeated across sessions', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: [correctionSession('solo', 5, '不要使用 any 类型')],
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    expect(result.cards.some((card) => card.kind === 'agreement')).toBe(false);
  });

  it('does not add agreements to the insight segment', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'insight',
      sessions: repeatedCorrection(),
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    expect(result.cards.some((card) => card.kind === 'agreement')).toBe(false);
  });

  it('still detects agreements when a model produced the other promotion cards', async () => {
    const runner: AiTaskRunnerLike = {
      run: async () => ({
        taskId: 'echo-card-extract',
        promptVersion: 'test',
        output: {
          cards: [{
            kind: 'playbook' as const,
            title: 'Model playbook',
            content: 'Model generated playbook.',
            source: { sessions: [{ sessionId: 'agreement-a', messageRefs: [{ messageIndex: 1, role: 'user' }] }] },
            confidence: 0.8,
            tags: [],
          }],
        },
      }),
    } as unknown as AiTaskRunnerLike;

    const result = await generateEchoCardsWithAi({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: repeatedCorrection(),
      trigger: 'manual',
      locale: 'zh',
      now,
      aiTaskRunner: runner,
    });

    expect(result.cards.some((card) => card.kind === 'agreement')).toBe(true);
    expect(result.cards.some((card) => card.kind === 'playbook')).toBe(true);
  });

  it('writes an English source label when the output locale is English', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: [
        correctionSession('en-a', 30, "Don't use the any type here, widen it properly."),
        correctionSession('en-b', 10, 'I said again: do not use any type in this package.'),
      ],
      trigger: 'manual',
      locale: 'en',
      now,
    });

    const agreement = result.cards.find((card) => card.kind === 'agreement');
    expect(agreement?.source.label).toMatch(/You said this \d+ times across \d+ sessions/);
  });
});

describe('agreement provenance reflects how the rule was detected', () => {
  const now = new Date('2026-11-09T12:00:00.000Z');

  function session(id: string, minutesAgo: number, text: string) {
    return {
      id,
      title: `${id} session`,
      createdAt: now.getTime() - (minutesAgo + 20) * 60_000,
      updatedAt: now.getTime() - minutesAgo * 60_000,
      defaultAgentRuntime: { name: 'Claude Code' },
      messages: [
        { role: 'assistant', content: 'Patch is ready.' },
        { role: 'user', content: text },
      ],
    };
  }

  it('labels a single explicit directive as a standing rule, not as a repeat', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: [session('d1', 10, '以后都用中文回复我，代码注释保持英文。')],
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    const agreement = result.cards.find((card) => card.kind === 'agreement');
    expect(agreement?.source.label).toBe('你明确说过这是长期规则');
    expect(agreement?.confidence).toBeGreaterThan(0.85);
  });

  it('still counts occurrences for the repetition path', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: [
        session('r1', 30, '说了多少次，不要使用 any 类型。'),
        session('r2', 10, '别用 any 类型，补上去。'),
      ],
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    const agreement = result.cards.find((card) => card.kind === 'agreement');
    expect(agreement?.source.label).toBe('你在 2 次对话里说过 2 次');
  });

  it('uses English provenance for a directive when the locale is English', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: [session('d2', 10, 'From now on, always run the tests before committing.')],
      trigger: 'manual',
      locale: 'en',
      now,
    });

    const agreement = result.cards.find((card) => card.kind === 'agreement');
    expect(agreement?.source.label).toBe('You stated this as a standing rule');
  });

  it('stores why the agreement exists as data, so the UI can say it in the reader\'s language', () => {
    const root = getTestMindRoot();
    generateEchoCards({
      mindRoot: root,
      segment: 'promotion',
      sessions: [session('d2', 10, '以后都用中文回复我，代码注释保持英文。')],
      trigger: 'manual',
      locale: 'en',
      now,
    });
    generateEchoCards({
      mindRoot: root,
      segment: 'promotion',
      sessions: [
        session('r3', 30, '说了多少次，不要使用 any 类型。'),
        session('r4', 10, '别用 any 类型，补上去。'),
      ],
      trigger: 'manual',
      locale: 'en',
      now,
    });

    // Read back from disk: provenance must survive normalization on read.
    const stored = readEchoCardsState(root).cards.filter((card) => card.kind === 'agreement');
    expect(stored.map((card) => card.source.agreement)).toEqual(expect.arrayContaining([
      { trigger: 'directive' },
      { trigger: 'repetition', occurrences: 2, sessions: 2 },
    ]));
  });

  it('ignores a batch script that opens many sessions with the same prompt', () => {
    const batch = Array.from({ length: 8 }, (_, i) => session(
      `batch${i}`,
      i,
      '你是金融query质量评审员。只输出严格JSON，不要输出其他文字。',
    ));

    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: batch,
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    expect(result.cards.some((card) => card.kind === 'agreement')).toBe(false);
  });
});


describe('approving an agreement card', () => {
  const now = new Date('2026-11-09T12:00:00.000Z');

  function directiveSession(id: string) {
    return {
      id,
      title: `${id} session`,
      updatedAt: now.getTime(),
      defaultAgentRuntime: { name: 'Codex' },
      messages: [
        { role: 'assistant', content: 'Done.' },
        { role: 'user', content: '以后都用 pnpm，不要用 npm。' },
      ],
    };
  }

  it('promotes an agreement instead of refusing it as the wrong kind', () => {
    // The promotion guard listed only playbook and practice, so agreements
    // could be generated and shown but never approved — from the UI or the CLI.
    const root = getTestMindRoot();
    const generated = generateEchoCards({
      mindRoot: root, segment: 'promotion', sessions: [directiveSession('a1')],
      trigger: 'manual', locale: 'zh', now,
    });
    const agreement = generated.cards.find((card) => card.kind === 'agreement');
    expect(agreement).toBeDefined();

    const result = reviewEchoPromotionCard(root, agreement!.id, 'approve');

    expect(result?.review.decision).toBe('approved');
    expect(result?.review.targetPath).toBe('.mindos/user-preferences.md');
  });

  it('normalizes an out-of-segment kind on read, so review never sees one', async () => {
    // Why the kind guard in reviewEchoPromotionCard cannot fire: reading state
    // coerces any kind that does not belong to the segment into that segment's
    // default, so a stored card is always promotable by the time review runs.
    // Worth locking because it is the reason the guard looks dead.
    const root = getTestMindRoot();
    generateEchoCards({
      mindRoot: root, segment: 'promotion', sessions: [directiveSession('a2')],
      trigger: 'manual', locale: 'zh', now,
    });
    const { writeEchoCardsState } = await import('./card-generator.js');
    const state = readEchoCardsState(root);
    const card = state.cards.find((item) => item.kind === 'agreement')!;
    card.kind = 'moment' as typeof card.kind;
    writeEchoCardsState(root, state);

    const stored = readEchoCardsState(root).cards.find((item) => item.id === card.id);
    expect(stored?.kind).toBe('playbook');
    expect(reviewEchoPromotionCard(root, card.id, 'approve')?.review.decision).toBe('approved');
  });
});

describe('agreements read from agent history, not just today\'s MindOS chats', () => {
  const now = new Date('2026-11-09T12:00:00.000Z');
  const DAY = 86_400_000;

  function historySession(id: string, daysAgo: number, text: string, runtime = 'Codex') {
    return {
      id,
      title: `${id} session`,
      createdAt: now.getTime() - daysAgo * DAY - 60_000,
      updatedAt: now.getTime() - daysAgo * DAY,
      defaultAgentRuntime: { name: runtime },
      messages: [
        { role: 'assistant', content: 'Done.' },
        { role: 'user', content: text },
      ],
    };
  }

  it('detects an agreement even when there were no MindOS chats today', () => {
    // A CLI-only user never has MindOS sessions in the window, so generation
    // used to return early and never look at the history at all.
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: [],
      agreementSessions: [historySession('codex:a', 3, '以后除非我专门指定，默认就跑一次吧。')],
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    const agreement = result.cards.find((card) => card.kind === 'agreement');
    expect(agreement?.content).toContain('默认就跑一次');
    expect(agreement?.source.sessions[0]?.runtime).toBe('Codex');
  });

  it('looks past the one-day window the other promotion cards use', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: [],
      agreementSessions: [historySession('codex:old', 12, '以后都用 pnpm，不要用 npm。')],
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    expect(result.cards.some((card) => card.kind === 'agreement')).toBe(true);
  });

  it('is not crowded out by the eight newest chats feeding the other cards', () => {
    const recentChats = Array.from({ length: 10 }, (_, i) => ({
      ...historySession(`mindos-${i}`, 0, '帮我看下这个函数', 'MindOS'),
      updatedAt: now.getTime() - (i + 1) * 60_000,
    }));
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: recentChats,
      agreementSessions: [...recentChats, historySession('codex:rule', 5, '以后都先跑测试再提交。')],
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    expect(result.cards.find((card) => card.kind === 'agreement')?.content).toContain('先跑测试');
  });

  it('still surfaces a real rule when a batch job floods the history', () => {
    const batch = Array.from({ length: 12 }, (_, i) => historySession(
      `claude-code:batch-${i}`, 1, '你是金融query质量评审员。只输出严格JSON，不要输出其他文字。', 'Claude Code',
    ));
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'promotion',
      sessions: [],
      agreementSessions: [...batch, historySession('codex:rule', 2, '以后都用中文回复我。')],
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    const agreements = result.cards.filter((card) => card.kind === 'agreement');
    expect(agreements.map((card) => card.content)).toEqual(['用中文回复我']);
  });

  it('ignores agreement history for segments that have no agreements', () => {
    const result = generateEchoCards({
      mindRoot: getTestMindRoot(),
      segment: 'insight',
      sessions: [],
      agreementSessions: [historySession('codex:a', 3, '以后都用 pnpm。')],
      trigger: 'manual',
      locale: 'zh',
      now,
    });

    expect(result.cards).toEqual([]);
  });

  it('keeps an approved agreement approved when the next run detects it again', () => {
    const root = getTestMindRoot();
    const input = {
      mindRoot: root,
      segment: 'promotion' as const,
      sessions: [],
      agreementSessions: [historySession('codex:a', 3, '以后都用 pnpm，不要用 npm。')],
      trigger: 'manual' as const,
      locale: 'zh' as const,
    };
    const first = generateEchoCards({ ...input, now });
    const id = first.cards.find((card) => card.kind === 'agreement')!.id;
    reviewEchoPromotionCard(root, id, 'approve');

    const second = generateEchoCards({ ...input, now: new Date(now.getTime() + DAY) });

    expect(second.cards.find((card) => card.id === id)?.review?.status).toBe('approved');
  });
});
