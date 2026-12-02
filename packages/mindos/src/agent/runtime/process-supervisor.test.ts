import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  killAllSupervisedProcesses,
  listSupervisedProcesses,
  registerProcessSupervisorShutdownHooks,
  resetProcessSupervisorForTest,
  spawnSupervisedProcess,
} from './process-supervisor.js';

type FakeProcess = EventEmitter & { platform: NodeJS.Platform };

function fakeProcess(platform: NodeJS.Platform = 'darwin'): FakeProcess {
  return Object.assign(new EventEmitter(), { platform });
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('condition not met in time');
}

describe('spawnSupervisedProcess', () => {
  it('kills the whole process tree, including a grandchild the child forked', async () => {
    const supervised = spawnSupervisedProcess({
      label: 'tree-kill-test',
      command: process.execPath,
      args: ['-e', [
        "const { spawn } = require('node:child_process');",
        "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
        'process.stdout.write(String(grandchild.pid) + "\\n");',
        'setInterval(() => {}, 1000);',
      ].join(' ')],
    });
    expect(listSupervisedProcesses().map((entry) => entry.id)).toContain(supervised.id);

    const grandchildPid = await new Promise<number>((resolve) => {
      supervised.child.stdout?.once('data', (chunk) => resolve(Number(String(chunk).trim())));
    });
    expect(isProcessAlive(grandchildPid)).toBe(true);

    supervised.kill({ graceMs: 500 });
    await supervised.exited;
    await waitFor(() => !isProcessAlive(grandchildPid));
    expect(supervised.alive).toBe(false);
    expect(listSupervisedProcesses().map((entry) => entry.id)).not.toContain(supervised.id);
  });

  it('escalates to SIGKILL when the child ignores SIGTERM', async () => {
    const supervised = spawnSupervisedProcess({
      label: 'sigterm-ignoring',
      command: process.execPath,
      args: ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 1000);"],
    });
    await new Promise<void>((resolve) => supervised.child.stdout?.once('data', () => resolve()));

    const startedAt = Date.now();
    supervised.kill({ graceMs: 200 });
    const exit = await supervised.exited;

    expect(exit.signal).toBe('SIGKILL');
    expect(Date.now() - startedAt).toBeLessThan(4_000);
  });

  it('forgets a process that exits on its own', async () => {
    const supervised = spawnSupervisedProcess({
      label: 'exits-alone',
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
    });
    const exit = await supervised.exited;
    expect(exit.code).toBe(0);
    expect(supervised.alive).toBe(false);
    expect(listSupervisedProcesses().map((entry) => entry.id)).not.toContain(supervised.id);
  });

  it('killAllSupervisedProcesses tears down every tracked process synchronously', async () => {
    const first = spawnSupervisedProcess({ label: 'a', command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] });
    const second = spawnSupervisedProcess({ label: 'b', command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] });

    killAllSupervisedProcesses();

    await Promise.all([first.exited, second.exited]);
    expect(listSupervisedProcesses()).toHaveLength(0);
  });
});

describe('registerProcessSupervisorShutdownHooks', () => {
  it('registers once per target and kills tracked processes on exit', async () => {
    const target = fakeProcess();
    const killSelf = vi.fn();
    const child = spawnSupervisedProcess({ label: 'hook', command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] });

    registerProcessSupervisorShutdownHooks({ target, killSelf });
    registerProcessSupervisorShutdownHooks({ target, killSelf });
    expect(target.listenerCount('exit')).toBe(1);

    target.emit('exit', 0);

    await child.exited;
    expect(listSupervisedProcesses()).toHaveLength(0);
  });

  it('re-raises SIGTERM only when it is the sole listener and never throws out of the hook', () => {
    const target = fakeProcess();
    const killAll = vi.fn(() => { throw new Error('boom'); });
    const killSelf = vi.fn();
    registerProcessSupervisorShutdownHooks({ target, killAll, killSelf });

    expect(() => target.emit('SIGTERM', 'SIGTERM')).not.toThrow();
    expect(killAll).toHaveBeenCalledTimes(1);
    expect(killSelf).toHaveBeenCalledWith('SIGTERM');

    const shared = fakeProcess();
    const sharedKillSelf = vi.fn();
    shared.on('SIGINT', () => {});
    registerProcessSupervisorShutdownHooks({ target: shared, killAll: vi.fn(), killSelf: sharedKillSelf });
    shared.emit('SIGINT', 'SIGINT');
    expect(sharedKillSelf).not.toHaveBeenCalled();
  });
});

describe('process group semantics', () => {
  it('spawns detached so the child has its own process group on Unix', async () => {
    if (process.platform === 'win32') return;
    const supervised = spawnSupervisedProcess({
      label: 'pgid',
      command: process.execPath,
      args: ['-e', 'process.stdout.write("ok\\n"); setInterval(() => {}, 1000);'],
    });
    await new Promise<void>((resolve) => supervised.child.stdout?.once('data', () => resolve()));
    const pid = supervised.pid!;
    // A detached child leads its own group, so signalling -pid reaches it.
    expect(() => process.kill(-pid, 0)).not.toThrow();
    supervised.kill({ graceMs: 200 });
    await supervised.exited;
  });

  it('uses the standard spawn when a custom spawn function is injected', () => {
    const fakeChild = Object.assign(new EventEmitter(), { pid: 4321, stdout: null, stderr: null, stdin: null, kill: vi.fn(), exitCode: null, signalCode: null });
    const spawnMock = vi.fn(() => fakeChild as never) as unknown as typeof spawn;

    const supervised = spawnSupervisedProcess({ label: 'injected', command: 'agent', args: ['--acp'], spawn: spawnMock });

    expect(spawnMock).toHaveBeenCalledWith('agent', ['--acp'], expect.objectContaining({ detached: true, stdio: ['pipe', 'pipe', 'pipe'] }));
    expect(supervised.pid).toBe(4321);
    fakeChild.emit('exit', 0, null);
    expect(supervised.alive).toBe(false);
  });
});
