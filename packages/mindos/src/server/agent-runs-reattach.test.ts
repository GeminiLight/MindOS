import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMindosApp } from './app.js';
import { createDefaultMindosHttpServices } from './services.js';
import {
  appendAgentRunEvent,
  completeAgentRun,
  getAgentRun,
  resetAgentRunsForTest,
  startAgentRun,
} from '../agent/ledger/run-ledger.js';
import { registerAgentRunCancelHandler } from '../agent/ledger/run-cancellation.js';
import {
  armAgentRunClientDisconnectCancel,
  resetAgentRunClientPresenceForTest,
} from '../agent/runtime/client-presence.js';

// Served by the Product Server route table, so the default runtime (npm /
// Desktop installs) can reattach too, not only the Next host.
const roots: string[] = [];
let app: ReturnType<typeof createMindosApp>;
beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'mindos-reattach-'));
  roots.push(root);
  app = createMindosApp({ services: createDefaultMindosHttpServices({ homeDir: root, readSettings: () => ({ mindRoot: root }) }), auth: 'host', staticFallback: false });
});
afterEach(() => {
  vi.useRealTimers();
  resetAgentRunClientPresenceForTest();
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});
const reattach = (url: string, signal?: AbortSignal) => app.fetch(new Request(url, signal ? { signal } : undefined));

type MindosEvent = { type: string; [key: string]: unknown };

class MindosSseReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = '';
  private readonly queue: MindosEvent[] = [];

  constructor(response: Response) {
    if (!response.body) throw new Error('missing stream body');
    this.reader = response.body.getReader();
  }

  async nextMatching(predicate: (event: MindosEvent) => boolean): Promise<MindosEvent> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const queued = this.shiftMatching(predicate);
      if (queued) return queued;

      const result = await Promise.race([
        this.reader.read(),
        new Promise<ReadableStreamReadResult<Uint8Array>>((_, reject) => {
          setTimeout(() => reject(new Error('timed out waiting for SSE event')), 1000);
        }),
      ]);
      if (result.done) break;
      this.buffer += this.decoder.decode(result.value, { stream: true });
      this.drainBuffer();
    }
    throw new Error('matching SSE event was not emitted');
  }

  async readAll(): Promise<MindosEvent[]> {
    while (true) {
      const result = await this.reader.read();
      if (result.done) break;
      this.buffer += this.decoder.decode(result.value, { stream: true });
      this.drainBuffer();
    }
    return [...this.queue];
  }

  async cancel(): Promise<void> {
    await this.reader.cancel();
  }

  private shiftMatching(predicate: (event: MindosEvent) => boolean): MindosEvent | undefined {
    const index = this.queue.findIndex(predicate);
    if (index < 0) return undefined;
    const [event] = this.queue.splice(index, 1);
    return event;
  }

  private drainBuffer(): void {
    let boundary = this.buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const block = this.buffer.slice(0, boundary);
      this.buffer = this.buffer.slice(boundary + 2);
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice('data:'.length).trim())
        .join('\n');
      if (data) this.queue.push(JSON.parse(data) as MindosEvent);
      boundary = this.buffer.indexOf('\n\n');
    }
  }
}

describe('/api/agent-runs/reattach', () => {
  beforeEach(() => {
    resetAgentRunsForTest();
  });

  it('replays existing assistant text and closes completed runs with done', async () => {
    const run = startAgentRun({
      agentKind: 'native-runtime',
      runtimeId: 'codex',
      displayName: 'Codex',
      chatSessionId: 'chat-reattach',
      permissionMode: 'ask',
      inputSummary: 'Recover',
    });
    appendAgentRunEvent(run.id, {
      type: 'text',
      category: 'text',
      data: { kind: 'text', channel: 'assistant', text: 'hello ' },
      visibility: 'debug',
    });
    appendAgentRunEvent(run.id, {
      type: 'text',
      category: 'text',
      data: { kind: 'text', channel: 'assistant', text: 'again' },
      visibility: 'debug',
    });
    completeAgentRun(run.id, { outputSummary: 'hello again' });

    const response = await reattach(`http://localhost/api/agent-runs/reattach?chatSessionId=chat-reattach&rootRunId=${run.id}`);
    const events = await new MindosSseReader(response).readAll();

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/event-stream');
    expect(events).toEqual([
      expect.objectContaining({ type: 'agent_run_context', rootRunId: run.id }),
      { type: 'text_delta', delta: 'hello ' },
      { type: 'text_delta', delta: 'again' },
      { type: 'done' },
    ]);
  });

  it('replays the terminal output summary when no text events survived', async () => {
    const run = startAgentRun({
      agentKind: 'native-runtime',
      runtimeId: 'codex',
      displayName: 'Codex',
      chatSessionId: 'chat-summary-reattach',
      permissionMode: 'full',
      inputSummary: 'Long running task',
    });
    completeAgentRun(run.id, { outputSummary: 'The background task completed successfully.' });

    const response = await reattach(`http://localhost/api/agent-runs/reattach?chatSessionId=chat-summary-reattach&rootRunId=${run.id}`);
    const events = await new MindosSseReader(response).readAll();

    expect(events).toEqual([
      expect.objectContaining({ type: 'agent_run_context', rootRunId: run.id }),
      { type: 'text_delta', delta: 'The background task completed successfully.' },
      { type: 'done' },
    ]);
  });

  it('streams live ledger events for a running run until it reaches a terminal state', async () => {
    const abort = new AbortController();
    const run = startAgentRun({
      agentKind: 'native-runtime',
      runtimeId: 'claude',
      displayName: 'Claude Code',
      chatSessionId: 'chat-live-reattach',
      permissionMode: 'ask',
      inputSummary: 'Keep going',
    });

    const response = await reattach(`http://localhost/api/agent-runs/reattach?chatSessionId=chat-live-reattach&rootRunId=${run.id}`, abort.signal);
    const stream = new MindosSseReader(response);
    await stream.nextMatching((event) => event.type === 'agent_run_context');

    appendAgentRunEvent(run.id, {
      type: 'text',
      category: 'text',
      data: { kind: 'text', channel: 'assistant', text: 'live chunk' },
      visibility: 'debug',
    });
    const textEvent = await stream.nextMatching((event) => event.type === 'text_delta');
    completeAgentRun(run.id, { outputSummary: 'live chunk' });
    const doneEvent = await stream.nextMatching((event) => event.type === 'done');
    abort.abort();
    await stream.cancel().catch(() => undefined);

    expect(textEvent).toEqual({ type: 'text_delta', delta: 'live chunk' });
    expect(doneEvent).toEqual({ type: 'done' });
  });

  it('replays bridge run ids for pending runtime permission events', async () => {
    const run = startAgentRun({
      agentKind: 'native-runtime',
      runtimeId: 'codex',
      displayName: 'Codex',
      chatSessionId: 'chat-permission-reattach',
      permissionMode: 'ask',
      inputSummary: 'Needs approval',
    });
    appendAgentRunEvent(run.id, {
      type: 'permission_requested',
      category: 'permission',
      runtime: 'codex',
      toolCallId: 'tool-1',
      toolName: 'Bash',
      metadata: {
        bridgeRunId: 'bridge-run-1',
        requestId: 'perm-1',
      },
      data: {
        kind: 'permission',
        action: 'command',
        status: 'requested',
        requestId: 'perm-1',
        resource: 'npm test',
        options: [{ id: 'accept', label: 'Allow once', intent: 'allow', scope: 'once' }],
      },
    });
    completeAgentRun(run.id);

    const response = await reattach(`http://localhost/api/agent-runs/reattach?chatSessionId=chat-permission-reattach&rootRunId=${run.id}`);
    const events = await new MindosSseReader(response).readAll();

    expect(events).toContainEqual(expect.objectContaining({
      type: 'runtime_permission_request',
      runId: 'bridge-run-1',
      requestId: 'perm-1',
      toolCallId: 'tool-1',
    }));
  });
});

describe('/api/agent-runs/reattach errors', () => {
  it('answers 400 without both ids and 404 for an unknown run', async () => {
    expect((await reattach('http://localhost/api/agent-runs/reattach?chatSessionId=x')).status).toBe(400);
    expect((await reattach('http://localhost/api/agent-runs/reattach?rootRunId=x')).status).toBe(400);
    const missing = await reattach('http://localhost/api/agent-runs/reattach?chatSessionId=x&rootRunId=nope');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'agent run was not found' });
  });
});

describe('client presence and the disconnect grace', () => {
  function runningRun(chatSessionId: string) {
    return startAgentRun({ agentKind: 'native-runtime', runtimeId: 'codex', displayName: 'Codex', chatSessionId, permissionMode: 'ask', inputSummary: 'x' });
  }

  it('cancels a run once every client has been gone for the grace period', async () => {
    vi.useFakeTimers();
    const run = runningRun('chat-grace');
    const cancel = vi.fn();
    registerAgentRunCancelHandler(run.id, cancel);
    const request = new AbortController();
    const dispose = armAgentRunClientDisconnectCancel({ runId: run.id, rootRunId: run.id, requestSignal: request.signal, graceMs: 1000 });
    request.abort();
    await vi.advanceTimersByTimeAsync(999);
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(getAgentRun(run.id)?.status).toBe('canceled');
    expect(getAgentRun(run.id)?.metadata).toMatchObject({ canceledBy: 'client-disconnect' });
    dispose();
  });

  it('keeps the run when a reattach stream arrives inside the grace period', async () => {
    vi.useFakeTimers();
    const run = runningRun('chat-reattach-grace');
    const request = new AbortController();
    const dispose = armAgentRunClientDisconnectCancel({ runId: run.id, rootRunId: run.id, requestSignal: request.signal, graceMs: 1000 });
    request.abort();
    await vi.advanceTimersByTimeAsync(500);
    const viewer = new AbortController();
    const response = await reattach(`http://localhost/api/agent-runs/reattach?chatSessionId=chat-reattach-grace&rootRunId=${run.id}`, viewer.signal);
    const stream = new MindosSseReader(response);
    await stream.nextMatching((event) => event.type === 'agent_run_context');
    await vi.advanceTimersByTimeAsync(5000);
    expect(getAgentRun(run.id)?.status).toBe('running');
    viewer.abort();
    await stream.cancel().catch(() => undefined);
    dispose();
  });

  it('does nothing once the lane has disposed the grace', async () => {
    vi.useFakeTimers();
    const run = runningRun('chat-disposed');
    const request = new AbortController();
    const dispose = armAgentRunClientDisconnectCancel({ runId: run.id, rootRunId: run.id, requestSignal: request.signal, graceMs: 100 });
    dispose();
    request.abort();
    await vi.advanceTimersByTimeAsync(1000);
    expect(getAgentRun(run.id)?.status).toBe('running');
  });
});
