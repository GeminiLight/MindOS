import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createStandaloneAgentTurnStream } from './agent-turn-service.js';
import { flushAllCapsuleWrites } from '../agent/capsules/store.js';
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

it('aborts and disposes a running runtime when the stream consumer closes', async () => {
  const { stream, dispose, abort } = setup(async emit => { emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'partial' } }); await new Promise(() => {}); });
  for await (const event of stream({ messages: [{ role: 'user', content: 'hello' }] })) { if (event.type === 'text_delta') break; }
  await expect.poll(() => dispose.mock.calls.length).toBe(1);
  expect(abort).toHaveBeenCalled();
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
