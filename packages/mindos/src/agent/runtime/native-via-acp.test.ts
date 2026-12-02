import { describe, expect, it, vi } from 'vitest';
import type { MindOSSSEvent } from '../turn/index.js';
import { runMindosAcpAgentTurn, type MindosAcpSessionUpdate } from '../turn/acp-lane.js';
import type { MindosNativeAgentTurnOptions } from './run-lane-shared.js';
import {
  createNativeRuntimeLane,
  runNativeTurnViaAcp,
  type AcpLaneSessionOpenOptions,
  type AcpRuntimeLaneDeps,
} from './lane-adapters.js';
import type { LaneSink } from './lane-runner.js';
import type { AcpPermissionEvent } from './acp-types.js';

/**
 * Codex runs through the official `codex-acp` adapter. The product surface
 * stays "Codex": the turn reports runtime `codex`, binds a `codex-thread` (the
 * ACP session id is the Codex thread id), and permission prompts reach the
 * native permission bridge, so the Web lane and unattended automations both
 * keep working.
 */

const codex = { id: 'codex', name: 'Codex', kind: 'codex' as const };

function fakeAcp(updates: MindosAcpSessionUpdate[] = [{ type: 'text', text: 'hello from codex-acp' }]) {
  const opened: Array<{ via: 'create' | 'load'; agentId: string; id?: string; options: AcpLaneSessionOpenOptions }> = [];
  const config: Array<[string, string]> = [];
  const modes: string[] = [];
  const deps: AcpRuntimeLaneDeps = {
    createSession: vi.fn(async (agentId: string, options: AcpLaneSessionOpenOptions) => {
      opened.push({ via: 'create', agentId, options });
      return { id: 'local-1', agentSessionId: 'thread-new', agentCapabilities: { sessionCapabilities: { resume: {} } } };
    }),
    loadSession: vi.fn(async (agentId: string, id: string, options: AcpLaneSessionOpenOptions) => {
      opened.push({ via: 'load', agentId, id, options });
      return { id: 'local-2', agentSessionId: id, agentCapabilities: { loadSession: true } };
    }),
    promptStream: vi.fn(async (_sessionId, _prompt, onUpdate) => {
      for (const update of updates) onUpdate(update);
    }),
    closeSession: vi.fn(async () => {}),
    setMode: vi.fn(async (_id: string, modeId: string) => { modes.push(modeId); }),
    setConfigOption: vi.fn(async (_id: string, configId: string, value: string) => { config.push([configId, value]); }),
  };
  return { deps, opened, config, modes };
}

function turnOptions(overrides: Partial<MindosNativeAgentTurnOptions> = {}) {
  const events: MindOSSSEvent[] = [];
  const options: MindosNativeAgentTurnOptions = {
    runtime: codex,
    cwd: '/work',
    prompt: 'Fix the bug.',
    permissionMode: 'ask',
    send: (event) => events.push(event),
    ...overrides,
  };
  return { options, events };
}

describe('running a Codex turn through codex-acp', () => {
  it('opens the codex-acp agent and reports the turn as Codex, bound to the thread', async () => {
    const acp = fakeAcp();
    const { options, events } = turnOptions();

    const result = await runNativeTurnViaAcp(options, acp.deps);

    expect(acp.opened).toMatchObject([{ via: 'create', agentId: 'codex-acp', options: { cwd: '/work', permissionMode: 'ask' } }]);
    expect(result).toEqual({ externalSessionId: 'thread-new' });
    expect(events).toContainEqual(expect.objectContaining({ type: 'runtime_binding', runtime: 'codex', externalSessionId: 'thread-new' }));
    expect(events).toContainEqual({ type: 'text_delta', delta: 'hello from codex-acp' });
    expect(events.some((event) => 'runtime' in event && event.runtime === 'acp')).toBe(false);
  });

  it('resumes the bound Codex thread instead of starting a new one', async () => {
    const acp = fakeAcp();
    const { options } = turnOptions({ runtime: { ...codex, externalSessionId: 'thread-7' } });

    const result = await runNativeTurnViaAcp(options, acp.deps);

    expect(acp.opened).toMatchObject([{ via: 'load', agentId: 'codex-acp', id: 'thread-7' }]);
    expect(result.externalSessionId).toBe('thread-7');
  });

  it.each([
    ['read', 'read-only'],
    ['ask', 'read-only'],
    ['auto', 'workspace-write'],
    ['full', 'agent-full-access'],
  ] as const)('maps MindOS %s permission to the Codex %s mode', async (permissionMode, mode) => {
    const acp = fakeAcp();
    await runNativeTurnViaAcp(turnOptions({ permissionMode }).options, acp.deps);
    expect(acp.modes).toEqual([mode]);
  });

  it('applies the chosen model and reasoning effort as Codex config options', async () => {
    const acp = fakeAcp();
    await runNativeTurnViaAcp(turnOptions({ modelOverride: 'gpt-6.1-sol', reasoningEffort: 'high' }).options, acp.deps);
    expect(acp.config).toEqual([['model', 'gpt-6.1-sol'], ['reasoning_effort', 'high']]);
  });

  it('routes Codex permission prompts to the native permission bridge', async () => {
    const acp = fakeAcp();
    const requestRuntimePermission = vi.fn(async () => ({ decision: 'allow', decisionIntent: 'allow' as const }));
    const { options } = turnOptions({ services: { requestRuntimePermission } });

    await runNativeTurnViaAcp(options, acp.deps);
    const resolve = acp.opened[0]!.options.resolvePermissionRequest!;
    const event: AcpPermissionEvent = {
      requestId: 'req-1', sessionId: 'local-1', toolCallId: 'tc-1', toolName: 'Edit', status: 'pending',
      options: [{ id: 'yes', label: 'Allow', kind: 'allow_once' }, { id: 'no', label: 'Reject', kind: 'reject_once' }],
      requestedAt: new Date(0).toISOString(),
    };

    expect(await resolve({ event, params: { toolCall: { title: 'Edit' } } })).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
    expect(requestRuntimePermission).toHaveBeenCalledWith(
      expect.objectContaining({ runtime: 'codex', toolName: 'Edit' }),
      expect.anything(),
    );
  });

  it('cancels a permission prompt when the host has no permission bridge', async () => {
    const acp = fakeAcp();
    await runNativeTurnViaAcp(turnOptions().options, acp.deps);
    const resolve = acp.opened[0]!.options.resolvePermissionRequest!;
    const event: AcpPermissionEvent = {
      requestId: 'req-1', sessionId: 'local-1', toolCallId: 'tc-1', toolName: 'Edit', status: 'pending',
      options: [{ id: 'yes', label: 'Allow', kind: 'allow_once' }], requestedAt: new Date(0).toISOString(),
    };
    expect(await resolve({ event, params: {} })).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('marks selected skills the Codex way, as $skill', async () => {
    let sentPrompt = '';
    const acp = fakeAcp();
    acp.deps.promptStream = vi.fn(async (_id: string, prompt: string) => { sentPrompt = prompt; });
    await runNativeTurnViaAcp(turnOptions({ prompt: 'Review /doc-review this', selectedSkills: [{ name: 'doc-review', source: 'user-selected' }] }).options, acp.deps);
    expect(sentPrompt).toContain('$doc-review');
    expect(sentPrompt).not.toContain('/doc-review');
  });

  it('returns the agent-reported failure as the turn error', async () => {
    const acp = fakeAcp([{ type: 'error', error: 'model overloaded' }]);
    // The lane retries a reported error with backoff; skip the real waits.
    acp.deps.runAcpTurn = (turn) => runMindosAcpAgentTurn({ ...turn, sleep: async () => {} });
    const { options } = turnOptions();

    const result = await runNativeTurnViaAcp(options, acp.deps);

    expect(result.error?.message).toContain('model overloaded');
  });

  it('refuses runtimes that have no ACP agent', async () => {
    await expect(runNativeTurnViaAcp(turnOptions({ runtime: { id: 'x', name: 'X', kind: 'mindos' as never } }).options, fakeAcp().deps))
      .rejects.toThrow(/no ACP agent/);
  });
});

describe('the native Codex lane', () => {
  it('hands the host\'s ACP services to the turn, so host turn mocks still see Codex turns', async () => {
    const acp = fakeAcp();
    const runTurn = vi.fn(async (_options: MindosNativeAgentTurnOptions) => ({ externalSessionId: 'thread-x' }));
    const lane = createNativeRuntimeLane({ runtime: codex, cwd: '/work', prompt: 'hi', permissionMode: 'ask' }, { runTurn, acp: acp.deps });
    const sink = { send: () => {}, requestPermission: vi.fn(), askUser: vi.fn(), permissionRunId: 'p', runContext: { rootRunId: 'r', parentRunId: 'r' }, updateRun: () => {} } as unknown as LaneSink;
    await lane.run(await lane.open({} as never), { signal: new AbortController().signal, timeoutMs: 1000 }, sink);
    expect(runTurn.mock.calls[0]![0].services?.acp).toBe(acp.deps);
  });

  it('fails clearly when a host runs Codex without ACP services', async () => {
    const { runMindosNativeAgentTurn } = await import('./run.js');
    const result = runMindosNativeAgentTurn(turnOptions().options);
    await expect(result).rejects.toThrow(/codex-acp/);
  });

  it('runs Codex through ACP when the host provides ACP session services', async () => {
    const acp = fakeAcp();
    const lane = createNativeRuntimeLane({ runtime: codex, cwd: '/work', prompt: 'hi', permissionMode: 'ask' }, { acp: acp.deps });
    const sink: LaneSink = {
      send: () => {},
      requestPermission: vi.fn(async () => ({ decision: 'allow' })),
      askUser: vi.fn(async () => ({ answers: [] })),
      permissionRunId: 'perm-1',
      runContext: { rootRunId: 'run-1', parentRunId: 'run-1' },
      updateRun: () => {},
    };

    const session = await lane.open({} as never);
    const result = await lane.run(session, { signal: new AbortController().signal, timeoutMs: 60_000 }, sink);

    expect(acp.opened).toMatchObject([{ agentId: 'codex-acp' }]);
    expect(result.externalSessionId).toBe('thread-new');
    expect(session.capsuleBinding).toMatchObject({ type: 'codex-thread', runtime: 'codex', externalSessionId: 'thread-new' });
  });
});

/**
 * Claude Code runs through the official `claude-agent-acp` adapter, the same
 * way Codex runs through codex-acp. The product surface stays "Claude Code".
 */
describe('running a Claude Code turn through claude-agent-acp', () => {
  const claude = { id: 'claude', name: 'Claude Code', kind: 'claude' as const };

  async function runClaude(overrides: Partial<MindosNativeAgentTurnOptions> = {}, acp = fakeAcp([{ type: 'text', text: 'hello from claude' }])) {
    const { runMindosNativeAgentTurn } = await import('./run.js');
    const { options, events } = turnOptions({ runtime: claude, ...overrides });
    const result = await runMindosNativeAgentTurn({ ...options, services: { ...options.services, acp: acp.deps } });
    return { result, events, acp };
  }

  it('opens the claude adapter and reports the turn as Claude Code, bound to its session', async () => {
    const { result, events, acp } = await runClaude();

    expect(acp.opened).toMatchObject([{ via: 'create', agentId: 'claude', options: { cwd: '/work' } }]);
    expect(result).toEqual({ externalSessionId: 'thread-new' });
    expect(events).toContainEqual(expect.objectContaining({ type: 'runtime_binding', runtime: 'claude', externalSessionId: 'thread-new' }));
    expect(events).toContainEqual({ type: 'text_delta', delta: 'hello from claude' });
    expect(events.some((event) => 'runtime' in event && event.runtime === 'acp')).toBe(false);
  });

  it('resumes the bound Claude session instead of starting a new one', async () => {
    const { result, acp } = await runClaude({ runtime: { ...claude, externalSessionId: 'claude-7' } });
    expect(acp.opened).toMatchObject([{ via: 'load', agentId: 'claude', id: 'claude-7' }]);
    expect(result.externalSessionId).toBe('claude-7');
  });

  it.each([
    ['read', undefined, 'plan'],
    ['ask', undefined, 'default'],
    ['auto', undefined, 'auto'],
    ['full', undefined, 'bypassPermissions'],
    ['full', 'plan', 'plan'],
  ] as const)('maps MindOS %s permission (agent mode %s) to the Claude %s mode', async (permissionMode, agentMode, mode) => {
    const { acp } = await runClaude({ permissionMode, ...(agentMode ? { agentMode } : {}) });
    expect(acp.modes).toEqual([mode]);
  });

  it('applies the chosen model and effort as Claude config options', async () => {
    const { acp } = await runClaude({ modelOverride: 'opus', reasoningEffort: 'high' });
    expect(acp.config).toEqual([['model', 'opus'], ['effort', 'high']]);
  });

  it('invokes a selected skill the Claude way, as a /skill command', async () => {
    let sentPrompt = '';
    const acp = fakeAcp();
    acp.deps.promptStream = vi.fn(async (_id: string, prompt: string) => { sentPrompt = prompt; });
    await runClaude({ prompt: 'Review this', selectedSkills: [{ name: 'doc-review', source: 'user-selected' }] }, acp);
    expect(sentPrompt).toMatch(/^\/doc-review /);
  });

  it('routes Claude permission prompts to the native permission bridge as runtime claude', async () => {
    const requestRuntimePermission = vi.fn(async () => ({ decision: 'allow', decisionIntent: 'allow' as const }));
    const { acp } = await runClaude({ services: { requestRuntimePermission } });
    const resolve = acp.opened[0]!.options.resolvePermissionRequest!;
    const event: AcpPermissionEvent = {
      requestId: 'req-1', sessionId: 'local-1', toolCallId: 'tc-1', toolName: 'Bash', status: 'pending',
      options: [{ id: 'yes', label: 'Allow', kind: 'allow_once' }], requestedAt: new Date(0).toISOString(),
    };
    expect(await resolve({ event, params: { toolCall: { title: 'Bash' } } })).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
    expect(requestRuntimePermission).toHaveBeenCalledWith(expect.objectContaining({ runtime: 'claude' }), expect.anything());
  });

  it('fails clearly when a host runs Claude without ACP services', async () => {
    const { runMindosNativeAgentTurn } = await import('./run.js');
    await expect(runMindosNativeAgentTurn(turnOptions({ runtime: claude }).options)).rejects.toThrow(/claude-agent-acp/);
  });
});
