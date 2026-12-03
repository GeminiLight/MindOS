import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createStandaloneAgentTurnStream } from './agent-turn-service.js';
import { flushAllCapsuleWrites, listAgentRunCapsules } from '../agent/capsules/store.js';
import { listRetrievalReceipts } from '../retrieval/receipt.js';
const roots: string[] = [];
afterEach(async () => { await flushAllCapsuleWrites(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
function setup(script: (emit: (event: unknown) => void) => Promise<void> = async emit => { emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'answer' } }); }) {
  const root = mkdtempSync(join(tmpdir(), 'mindos-turn-service-')); roots.push(root);
  let listener: ((event: unknown) => void) | undefined;
  const dispose = vi.fn(); const abort = vi.fn();
  const createRuntime = vi.fn(async (options: any) => ({
    session: { subscribe(fn: (event: unknown) => void) { listener = fn; return () => { listener = undefined; }; }, prompt: async () => script(event => listener?.(event)), abort, dispose, steer: vi.fn() },
    turnPrompt: options.turnPrompt, agentRunContextResource: {}, model: {}, modelName: 'fake', provider: 'fake', apiKey: 'fake', lastUserContent: 'hello', extensionLoadErrors: [],
  } as any));
  const stream = createStandaloneAgentTurnStream({ mindRoot: root, homeDir: root, readSettings: () => ({}), createRuntime });
  return { stream, createRuntime, dispose, abort, root };
}
it('executes a default Product Server turn through the shared lane and disposes the runtime', async () => {
  const { stream, createRuntime, dispose } = setup();
  const events = await Array.fromAsync(stream({ messages: [{ role: 'user', content: 'hello' }], maxSteps: 2 }));
  expect(events).toContainEqual({ type: 'text_delta', delta: 'answer' });
  expect(events).toContainEqual({ type: 'done' });
  expect(events.some(event => event.type === 'agent_run_context')).toBe(true);
  expect(createRuntime).toHaveBeenCalledOnce(); expect(dispose).toHaveBeenCalledOnce();
});
it('surfaces budget exhaustion without a successful terminal frame', async () => {
  const { stream, dispose } = setup(async emit => { emit({ type: 'turn_end', toolResults: [{ toolName: 'read_file', content: [] }] }); });
  const events = await Array.fromAsync(stream({ messages: [{ role: 'user', content: 'hello' }], maxSteps: 1 }));
  expect(events.filter(event => event.type === 'error')).toHaveLength(1);
  expect(events.some(event => event.type === 'done')).toBe(false);
  expect(dispose).toHaveBeenCalledOnce();
});
it('rejects invalid input before opening a runtime', async () => {
  const { stream, createRuntime } = setup();
  const events = await Array.fromAsync(stream({ messages: [] }));
  expect(events).toEqual([{ type: 'error', message: expect.any(String) }]);
  expect(createRuntime).not.toHaveBeenCalled();
});

it('keeps a run going for the reattach grace when the client leaves, then cancels and disposes it', async () => {
  vi.stubEnv('MINDOS_AGENT_CLIENT_DISCONNECT_GRACE_MS', '300');
  try {
    const { stream, dispose, abort } = setup(async emit => { emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'partial' } }); await new Promise(() => {}); });
    for await (const event of stream({ messages: [{ role: 'user', content: 'hello' }] })) { if (event.type === 'text_delta') break; }
    // Leaving is not a stop: within the grace the run is untouched, so a reload can reattach.
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(abort).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    await expect.poll(() => dispose.mock.calls.length, { timeout: 3000 }).toBe(1);
    expect(abort).toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

/**
 * The standalone Product Server (what the CLI starts and mobile connects to)
 * must give the agent the same turn as the Web host does: mode instructions,
 * the selected skill, slash-command modes, and the same attachment limits.
 */
async function promptFor(body: Record<string, unknown>): Promise<{ prompt: string; permissionMode: string; events: Array<{ type: string; message?: string }> }> {
  const { stream, createRuntime } = setup();
  const events: Array<{ type: string; message?: string }> = [];
  for await (const event of stream(body)) { events.push(event as { type: string; message?: string }); if (event.type === 'text_delta' || event.type === 'error') break; }
  const options = createRuntime.mock.calls[0]?.[0] as { turnPrompt?: string; permissionMode?: string } | undefined;
  return { prompt: options?.turnPrompt ?? '', permissionMode: options?.permissionMode ?? '', events };
}

it('tells the agent it is in Plan mode and runs it read-only', async () => {
  const { prompt, permissionMode } = await promptFor({ messages: [{ role: 'user', content: 'refactor the sync daemon' }], agentMode: 'plan', permissionMode: 'full' });
  expect(prompt).toContain('## Agent Mode: Plan');
  expect(prompt).toContain('refactor the sync daemon');
  expect(permissionMode).toBe('read');
});

it('honours a /plan or /goal command typed at the start of the message', async () => {
  const plan = await promptFor({ messages: [{ role: 'user', content: '/plan migrate the database' }] });
  expect(plan.prompt).toContain('## Agent Mode: Plan');
  expect(plan.prompt).not.toContain('/plan migrate');
  const goal = await promptFor({ messages: [{ role: 'user', content: '/goal ship the release' }] });
  expect(goal.prompt).toContain('## Agent Mode: Goal');
});

it('asks the agent to load the skill the user selected', async () => {
  const { prompt } = await promptFor({ messages: [{ role: 'user', content: 'review this', skillName: 'doc-review' }] });
  expect(prompt).toContain('load_skill("doc-review")');
});

it('rejects an uploaded file over the attachment limit instead of silently truncating it', async () => {
  const { prompt, events } = await promptFor({
    messages: [{ role: 'user', content: 'summarise' }],
    uploadedFiles: [{ name: 'huge.txt', content: 'x'.repeat(2_000_000) }],
  });
  expect(prompt).toBe('');
  expect(events.find((event) => event.type === 'error')?.message).toMatch(/huge\.txt.*too large|exceed/i);
});

it('gives the built-in agent the knowledge base rules and the user preferences, like the Web host', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mindos-standalone-init-'));
  roots.push(root);
  writeFileSync(join(root, 'INSTRUCTION.md'), '# Always cite sources in notes');
  writeFileSync(join(root, 'CONFIG.json'), JSON.stringify({ title: 'KB', uiSchema: { huge: true } }));
  mkdirSync(join(root, '.mindos'), { recursive: true });
  writeFileSync(join(root, '.mindos', 'user-preferences.md'), '- Answer in short bullet points');
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'mindos-standalone-skills-'));
  roots.push(runtimeRoot);
  mkdirSync(join(runtimeRoot, 'skills', 'mindos', 'references'), { recursive: true });
  writeFileSync(join(runtimeRoot, 'skills', 'mindos', 'SKILL.md'), 'MINDOS SKILL BODY');
  writeFileSync(join(runtimeRoot, 'skills', 'mindos', 'references', 'write-supplement.md'), 'WRITE SUPPLEMENT');

  const createRuntime = vi.fn(async (options: any) => ({
    session: { subscribe() { return () => {}; }, prompt: async () => {}, abort: vi.fn(), dispose: vi.fn(), steer: vi.fn() },
    turnPrompt: options.turnPrompt, agentRunContextResource: {}, model: {}, modelName: 'fake', provider: 'fake', apiKey: 'fake', lastUserContent: 'hi', extensionLoadErrors: [],
  }));
  const stream = createStandaloneAgentTurnStream({ mindRoot: root, homeDir: root, runtimeRoot, readSettings: () => ({}), createRuntime });
  await Array.fromAsync(stream({ messages: [{ role: 'user', content: 'take a note' }] }));

  const prompt = (createRuntime.mock.calls[0]?.[0] as { turnPrompt: string }).turnPrompt;
  expect(prompt).toContain('MINDOS SKILL BODY');
  expect(prompt).toContain('WRITE SUPPLEMENT');
  expect(prompt).toContain('- Answer in short bullet points');
  expect(prompt).toContain('# Always cite sources in notes');
  expect(prompt).not.toContain('uiSchema');
});

function fakePiRuntime() {
  return vi.fn(async (options: any) => ({
    session: { subscribe() { return () => {}; }, prompt: async () => {}, abort: vi.fn(), dispose: vi.fn(), steer: vi.fn() },
    turnPrompt: options.turnPrompt, agentRunContextResource: {}, model: {}, modelName: 'fake', provider: 'fake', apiKey: 'fake', lastUserContent: 'hi', extensionLoadErrors: [],
  }));
}

it('recalls relevant knowledge into the turn and links the receipt to the run, like the Web host', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mindos-standalone-recall-'));
  roots.push(root);
  mkdirSync(join(root, 'notes'));
  writeFileSync(join(root, 'notes', 'deploy.md'), '# Deploy checklist\n\nRotate the staging keys before every deploy.');
  const search = vi.fn(async () => [{ path: 'notes/deploy.md', snippet: 'Rotate the staging keys', score: 5 }]);
  const createRuntime = fakePiRuntime();
  const stream = createStandaloneAgentTurnStream({ mindRoot: root, homeDir: root, readSettings: () => ({}), createRuntime, search });
  await Array.fromAsync(stream({ messages: [{ role: 'user', content: 'what do I do before a deploy?' }], chatSessionId: 'chat-recall' }));
  await flushAllCapsuleWrites();

  expect(search).toHaveBeenCalledWith('what do I do before a deploy?', expect.objectContaining({ limit: expect.any(Number) }));
  const prompt = (createRuntime.mock.calls[0]?.[0] as { turnPrompt: string }).turnPrompt;
  expect(prompt).toContain('Rotate the staging keys before every deploy.');
  const [receipt] = listRetrievalReceipts(root);
  expect(receipt?.outcome).toBe('selected');
  expect(receipt?.metadata).toMatchObject({ chatSessionId: 'chat-recall' });
  const [capsule] = listAgentRunCapsules(root);
  expect(capsule?.request.context.receiptIds).toEqual([receipt!.id]);
  expect(capsule?.request.context.assetIds.length).toBe(1);
});

it('skips recall without searching when the user turned it off, and still answers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mindos-standalone-recall-off-'));
  roots.push(root);
  const search = vi.fn(async () => []);
  const createRuntime = fakePiRuntime();
  const stream = createStandaloneAgentTurnStream({ mindRoot: root, homeDir: root, readSettings: () => ({ agent: { activeRecall: { enabled: false } } }), createRuntime, search });
  const events = await Array.fromAsync(stream({ messages: [{ role: 'user', content: 'hello there' }] }));

  expect(search).not.toHaveBeenCalled();
  expect(createRuntime).toHaveBeenCalledOnce();
  expect(events.some(event => event.type === 'error')).toBe(false);
  expect(listRetrievalReceipts(root)[0]?.outcome).toBe('skipped');
});

it('answers without recalled knowledge when search fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mindos-standalone-recall-fail-'));
  roots.push(root);
  const search = vi.fn(async () => { throw new Error('index unavailable'); });
  const createRuntime = fakePiRuntime();
  const stream = createStandaloneAgentTurnStream({ mindRoot: root, homeDir: root, readSettings: () => ({}), createRuntime, search });
  const events = await Array.fromAsync(stream({ messages: [{ role: 'user', content: 'hello there' }] }));

  expect(createRuntime).toHaveBeenCalledOnce();
  expect(events.some(event => event.type === 'error')).toBe(false);
  expect(listRetrievalReceipts(root)[0]?.outcome).toBe('error');
});

it('runs a built-in assistant the host resolved (no assistant file needed), with its rules and permission', async () => {
  const { stream, createRuntime } = setup();
  const events = await Array.fromAsync(stream(
    { messages: [{ role: 'user', content: 'tidy the inbox' }], assistantId: 'inbox-organizer' },
    { activeAssistant: { id: 'inbox-organizer', name: 'Inbox Organizer', source: 'builtin-default', permissionMode: 'auto', maxPermissionMode: 'auto', instructions: 'SORT INTO SPACES', skills: [], mcp: [] } },
  ));
  expect(events.some(event => event.type === 'error')).toBe(false);
  const options = createRuntime.mock.calls[0]?.[0] as { turnPrompt: string; permissionMode: string };
  expect(options.turnPrompt).toContain('SORT INTO SPACES');
  expect(options.permissionMode).toBe('auto');
});

it('still rejects an unknown assistant id that the host did not resolve', async () => {
  const { stream, createRuntime } = setup();
  const events = await Array.fromAsync(stream({ messages: [{ role: 'user', content: 'hi' }], assistantId: 'no-such-assistant' }));
  expect(events).toEqual([{ type: 'error', message: 'Assistant not found: no-such-assistant' }]);
  expect(createRuntime).not.toHaveBeenCalled();
});
