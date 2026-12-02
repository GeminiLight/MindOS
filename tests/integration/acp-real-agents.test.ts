/**
 * Real-agent smoke test for the ACP lane.
 *
 * Drives the official adapters (codex-acp, claude-agent-acp) through the same
 * entry points MindOS uses: `runNativeTurnViaAcp` for turns (the path Codex
 * chats and approval-gated automations take) and the ACP session functions for
 * fork. Each scenario here is a bug that unit tests with fakes did not catch:
 * resume losing context, a pooled process keeping the first turn's approval
 * policy, a changed environment not reaching the agent, fork failing on Codex.
 *
 * It spends real tokens and needs the CLIs signed in, so it only runs when
 * asked:
 *
 *   pnpm --filter @geminilight/mindos build
 *   MINDOS_REAL_AGENTS=codex,claude pnpm run test:integration -- acp-real-agents
 *
 * Run it before bumping PINNED_ACP_ADAPTERS or changing the ACP lane.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ENABLED = new Set((process.env.MINDOS_REAL_AGENTS ?? '').split(',').map((s) => s.trim()).filter(Boolean));
const dist = join(__dirname, '..', '..', 'packages', 'mindos', 'dist');
const load = (path: string) => import(pathToFileURL(join(dist, path)).href);

type Event = { type: string; runtime?: string; delta?: string; externalSessionId?: string };
type Permission = { runtime: string; toolName: string };

const AGENTS = [
  { kind: 'codex' as const, name: 'Codex', agentId: 'codex-acp', effort: 'low' },
  { kind: 'claude' as const, name: 'Claude Code', agentId: 'claude', effort: 'low' },
];

for (const agent of AGENTS) {
  describe.skipIf(!ENABLED.has(agent.kind))(`${agent.name} through its ACP adapter`, { sequential: true }, () => {
    let runtime: { runNativeTurnViaAcp: Function };
    let acp: Record<string, Function>;
    let deps: unknown;
    let cwd: string;
    let thread: string | undefined;

    beforeAll(async () => {
      if (!existsSync(join(dist, 'server', 'acp-lane-deps.js'))) {
        throw new Error('Build the product package first: pnpm --filter @geminilight/mindos build');
      }
      runtime = await load('agent/runtime/index.js');
      acp = await load('protocols/acp/index.js');
      deps = (await load('server/acp-lane-deps.js')).createServerAcpLaneDeps();
      cwd = mkdtempSync(join(tmpdir(), `mindos-real-${agent.kind}-`));
    });

    afterAll(async () => {
      await acp?.closeAllSessions?.();
      if (cwd) rmSync(cwd, { recursive: true, force: true });
    });

    async function turn(prompt: string, options: {
      permissionMode?: 'read' | 'ask' | 'auto' | 'full';
      env?: Record<string, string>;
      decide?: (request: Permission) => 'allow' | 'deny';
      signal?: AbortSignal;
      fresh?: boolean;
    } = {}) {
      const events: Event[] = [];
      const permissions: Permission[] = [];
      const result = await runtime.runNativeTurnViaAcp({
        runtime: { kind: agent.kind, id: agent.kind, name: agent.name, ...(thread && !options.fresh ? { externalSessionId: thread } : {}) },
        cwd,
        prompt,
        permissionMode: options.permissionMode ?? 'auto',
        reasoningEffort: agent.effort,
        ...(options.env ? { runtimeEnv: options.env } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        send: (event: Event) => events.push(event),
        services: {
          requestRuntimePermission: async (request: Permission) => {
            permissions.push(request);
            const decision = options.decide?.(request) ?? 'allow';
            return decision === 'allow'
              ? { decision: 'allow', decisionIntent: 'allow' }
              : { decision: 'deny', decisionIntent: 'deny' };
          },
        },
      }, deps);
      const text = events.filter((e) => e.type === 'text_delta').map((e) => e.delta).join('');
      return { result, events, permissions, text };
    }

    const liveSessionIds = () => acp.getActiveSessions().filter((s: { agentId: string }) => s.agentId === agent.agentId).map((s: { id: string }) => s.id);

    it('answers a new turn and reports it as the native runtime, bound to an agent session', async () => {
      const { result, events, text } = await turn('Remember the word "lantern". Reply with exactly: OK');
      expect(result.error).toBeUndefined();
      expect(text).toMatch(/OK/i);
      expect(result.externalSessionId).toBeTruthy();
      expect(events.find((e) => e.type === 'runtime_binding')).toMatchObject({ runtime: agent.kind, externalSessionId: result.externalSessionId });
      expect(events.some((e) => e.runtime === 'acp')).toBe(false);
      thread = result.externalSessionId;
    }, 240_000);

    it('resumes the same session and still remembers the earlier turn', async () => {
      const { result, text } = await turn('Which word did I ask you to remember? Answer with the word only.');
      expect(result.error).toBeUndefined();
      expect(result.externalSessionId).toBe(thread);
      expect(text.toLowerCase()).toContain('lantern');
    }, 240_000);

    it('asks before writing a file after switching from Auto to Ask, and writes it once allowed', async () => {
      const { result, permissions } = await turn('Create a file named allowed.txt containing the word lantern. Then reply DONE.', {
        permissionMode: 'ask',
        decide: () => 'allow',
      });
      expect(result.error).toBeUndefined();
      expect(permissions.length).toBeGreaterThan(0);
      expect(permissions.every((p) => p.runtime === agent.kind)).toBe(true);
      expect(existsSync(join(cwd, 'allowed.txt'))).toBe(true);
    }, 300_000);

    it('does not write the file when the approval is denied', async () => {
      const { permissions } = await turn('Create a file named denied.txt containing the word lantern. Then reply DONE.', {
        permissionMode: 'ask',
        decide: () => 'deny',
      });
      expect(permissions.length).toBeGreaterThan(0);
      expect(existsSync(join(cwd, 'denied.txt'))).toBe(false);
    }, 300_000);

    it('reuses the live process under the same launch configuration, and starts a new one when the env changes', async () => {
      await turn('Reply with exactly: OK', { env: { MINDOS_SMOKE_PROBE: 'one' } });
      const first = liveSessionIds();
      await turn('Reply with exactly: OK', { env: { MINDOS_SMOKE_PROBE: 'one' } });
      expect(liveSessionIds()).toEqual(first);
      await turn('Reply with exactly: OK', { env: { MINDOS_SMOKE_PROBE: 'two' } });
      const after = liveSessionIds();
      expect(after).toHaveLength(1);
      expect(after).not.toEqual(first);
    }, 600_000);

    it('forks the session into a new one that keeps the earlier context', async () => {
      await acp.closeAllSessions();
      const forked = await acp.forkSession(agent.agentId, thread, { cwd, permissionMode: 'auto' });
      expect(forked.agentSessionId).toBeTruthy();
      expect(forked.agentSessionId).not.toBe(thread);
      const reply = await acp.prompt(forked.id, 'Which word did I ask you to remember? Answer with the word only.');
      expect(String(reply.text ?? '').toLowerCase()).toContain('lantern');
      await acp.closeSession(forked.id, { closeAgentSession: false });
    }, 300_000);

    it('stops a turn promptly when it is cancelled', async () => {
      const controller = new AbortController();
      const started = Date.now();
      setTimeout(() => controller.abort(new Error('cancelled by the smoke test')), 4_000);
      const { result } = await turn('Count slowly from 1 to 500, one number per line.', { signal: controller.signal, fresh: true });
      expect(Date.now() - started).toBeLessThan(60_000);
      expect(result.error).toBeDefined();
    }, 120_000);
  });
}

describe.skipIf(ENABLED.size > 0)('real-agent smoke test', () => {
  it('is skipped unless MINDOS_REAL_AGENTS names the agents to drive (codex, claude)', () => {
    expect(ENABLED.size).toBe(0);
  });
});
