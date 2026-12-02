import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  appendBoundedLog,
  clearLoginShellEnvValueCache,
  killChildWithEscalation,
  readLoginShellEnvValue,
  runMindosNativeAgentTurn,
  type MindOSSSEvent,
} from './index.js';
import { runMindosAcpAgentTurn } from '../turn/acp-lane.js';

type FakeChild = {
  kills: string[];
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  exitListeners: Array<() => void>;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: string, listener: () => void): FakeChild;
};

function createFakeChild(): FakeChild {
  return {
    kills: [],
    exitCode: null,
    signalCode: null,
    exitListeners: [],
    kill(signal: NodeJS.Signals = 'SIGTERM') {
      this.kills.push(signal);
      return true;
    },
    once(event: string, listener: () => void) {
      if (event === 'exit') this.exitListeners.push(listener);
      return this;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('killChildWithEscalation', () => {
  it('escalates to SIGKILL after the grace period when the child ignores SIGTERM', () => {
    vi.useFakeTimers();
    const child = createFakeChild();
    killChildWithEscalation(child, 100);
    expect(child.kills).toEqual(['SIGTERM']);
    vi.advanceTimersByTime(100);
    expect(child.kills).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('does not escalate when the child exits within the grace period', () => {
    vi.useFakeTimers();
    const child = createFakeChild();
    killChildWithEscalation(child, 100);
    for (const listener of child.exitListeners) listener();
    vi.advanceTimersByTime(200);
    expect(child.kills).toEqual(['SIGTERM']);
  });

  it('is a no-op when the child has already exited', () => {
    const child = createFakeChild();
    child.exitCode = 0;
    killChildWithEscalation(child, 100);
    expect(child.kills).toEqual([]);
  });
});

describe('appendBoundedLog', () => {
  it('keeps only the most recent output once the cap is reached', () => {
    let log = '';
    log = appendBoundedLog(log, 'aaaa', 10);
    log = appendBoundedLog(log, 'bbbb', 10);
    log = appendBoundedLog(log, 'cccc', 10);
    expect(log.length).toBeLessThanOrEqual(10);
    expect(log.endsWith('cccc')).toBe(true);
  });

  it('returns short logs unchanged', () => {
    expect(appendBoundedLog('ab', 'cd', 10)).toBe('abcd');
  });
});

describe('native runtime error redaction', () => {
  it('redacts secrets from transport failures before sending them to the client', async () => {
    const events: MindOSSSEvent[] = [];
    const secret = 'sk-aaaaaaaaaaaaaaaaaaaaaaaa';
    const result = await runMindosNativeAgentTurn({
      runtime: { kind: 'claude', id: 'claude', name: 'Claude Code' },
      cwd: '/tmp',
      prompt: 'hi',
      send: (event) => events.push(event),
      services: {
        acp: {
          createSession: async () => ({ id: 's', agentSessionId: 'a' }),
          promptStream: async () => { throw new Error(`request failed: api_key=${secret}`); },
          closeSession: async () => {},
          runAcpTurn: (turn) => runMindosAcpAgentTurn({ ...turn, sleep: async () => {} }),
        },
      },
    });

    expect(result.error).toBeDefined();
    expect(result.error?.message).not.toContain(secret);
    const errorEvent = events.find((event) => event.type === 'error') as { message: string } | undefined;
    expect(errorEvent).toBeDefined();
    expect(errorEvent!.message).not.toContain(secret);
  });
});

describe('login shell environment value caching', () => {
  it('reads each key through the shell only once per process', () => {
    clearLoginShellEnvValueCache();
    let calls = 0;
    const reader = (key: string) => {
      calls += 1;
      return key === 'MINDOS_CACHED_KEY' ? 'cached-value' : undefined;
    };

    expect(readLoginShellEnvValue('MINDOS_CACHED_KEY', {}, reader)).toBe('cached-value');
    expect(readLoginShellEnvValue('MINDOS_CACHED_KEY', {}, reader)).toBe('cached-value');
    expect(calls).toBe(1);
  });

  it('caches missing keys too, so absent vars do not re-trigger slow shell probes', () => {
    clearLoginShellEnvValueCache();
    let calls = 0;
    const reader = () => {
      calls += 1;
      return undefined;
    };

    expect(readLoginShellEnvValue('MINDOS_MISSING_KEY', {}, reader)).toBeUndefined();
    expect(readLoginShellEnvValue('MINDOS_MISSING_KEY', {}, reader)).toBeUndefined();
    expect(calls).toBe(1);
  });

  it('caches keys independently', () => {
    clearLoginShellEnvValueCache();
    const reader = (key: string) => (key === 'MINDOS_KEY_A' ? 'a-value' : undefined);
    expect(readLoginShellEnvValue('MINDOS_KEY_A', {}, reader)).toBe('a-value');
    expect(readLoginShellEnvValue('MINDOS_KEY_B', {}, reader)).toBeUndefined();
    expect(readLoginShellEnvValue('MINDOS_KEY_A', {}, reader)).toBe('a-value');
  });
});
