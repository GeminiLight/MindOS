// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EchoAgentHooks } from '@/components/echo/EchoAgentHooks';
import { messages } from '@/lib/i18n';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const p = messages.zh.echoPages;
type State = 'installed' | 'stale' | 'absent' | 'unreadable' | 'agent-missing';

function snapshot(claude: State, codex: State) {
  return {
    command: '"/usr/local/bin/node" "/opt/mindos/bin/cli.js" echo --context',
    agents: [
      { agent: 'claude', state: claude, path: '/home/u/.claude/settings.json' },
      { agent: 'codex', state: codex, path: '/home/u/.codex/hooks.json' },
    ],
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('EchoAgentHooks', () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  async function mount(initial: ReturnType<typeof snapshot>) {
    fetchMock.mockResolvedValueOnce(json(initial));
    await act(async () => { root.render(<EchoAgentHooks p={p} />); });
    await act(async () => {});
  }
  const query = (selector: string) => document.querySelector(selector) as HTMLElement | null;
  const toggle = (agent: string) => query(`[data-testid="echo-agent-hooks-${agent}"] [role="switch"]`)!;
  const posts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');

  it('starts off for every installed agent', async () => {
    await mount(snapshot('absent', 'absent'));

    expect(query('[data-testid="echo-agent-hooks"]')?.textContent).toContain(p.agentHooksTitle);
    expect(toggle('claude').getAttribute('aria-checked')).toBe('false');
    expect(toggle('codex').getAttribute('aria-checked')).toBe('false');
  });

  it('hides an agent that is not installed, and the whole row when none is', async () => {
    await mount(snapshot('absent', 'agent-missing'));
    expect(query('[data-testid="echo-agent-hooks-codex"]')).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    await mount(snapshot('agent-missing', 'agent-missing'));
    expect(query('[data-testid="echo-agent-hooks"]')).toBeNull();
  });

  it('shows nothing when the status cannot be loaded', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { root.render(<EchoAgentHooks p={p} />); });
    expect(query('[data-testid="echo-agent-hooks"]')).toBeNull();
  });

  it('asks before writing, naming the exact file, and writes nothing on cancel', async () => {
    await mount(snapshot('absent', 'absent'));

    await act(async () => { toggle('codex').click(); });

    const dialog = query('[data-testid="echo-agent-hooks-confirm"]');
    expect(dialog?.textContent).toContain('/home/u/.codex/hooks.json');
    expect(dialog?.textContent).toContain(p.agentHooksConfirmCodexNote);
    expect(posts()).toHaveLength(0);

    const cancel = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === p.agentHooksCancel)!;
    await act(async () => { cancel.click(); });
    expect(posts()).toHaveLength(0);
  });

  it('installs after confirmation and reflects the new state', async () => {
    await mount(snapshot('absent', 'absent'));
    fetchMock.mockResolvedValueOnce(json(snapshot('installed', 'absent')));

    await act(async () => { toggle('claude').click(); });
    expect(query('[data-testid="echo-agent-hooks-confirm"]')?.textContent).not.toContain(p.agentHooksConfirmCodexNote);
    await act(async () => { query('[data-testid="echo-agent-hooks-confirm-action"]')!.click(); });

    expect(JSON.parse(posts()[0]![1].body as string)).toEqual({ agent: 'claude', action: 'install', confirmed: true });
    expect(toggle('claude').getAttribute('aria-checked')).toBe('true');
  });

  it('turns off without a dialog, since it only removes MindOS\'s own entry', async () => {
    await mount(snapshot('installed', 'absent'));
    fetchMock.mockResolvedValueOnce(json(snapshot('absent', 'absent')));

    await act(async () => { toggle('claude').click(); });

    expect(query('[data-testid="echo-agent-hooks-confirm"]')).toBeNull();
    expect(JSON.parse(posts()[0]![1].body as string)).toEqual({ agent: 'claude', action: 'uninstall' });
    expect(toggle('claude').getAttribute('aria-checked')).toBe('false');
  });

  it('offers an update when the hook points at an old MindOS or Node', async () => {
    await mount(snapshot('stale', 'absent'));

    expect(toggle('claude').getAttribute('aria-checked')).toBe('true');
    await act(async () => { query('[data-testid="echo-agent-hooks-claude-update"]')!.click(); });
    expect(query('[data-testid="echo-agent-hooks-confirm"]')).not.toBeNull();
  });

  it('disables the switch for a settings file MindOS will not edit, and says why', async () => {
    await mount(snapshot('unreadable', 'absent'));

    expect(toggle('claude').hasAttribute('disabled')).toBe(true);
    expect(query('[data-testid="echo-agent-hooks-claude-error"]')?.getAttribute('title')).toBe(p.agentHooksUnreadable);
  });

  it('shows the server\'s reason when the write fails', async () => {
    await mount(snapshot('absent', 'absent'));
    fetchMock.mockResolvedValueOnce(json({ error: 'Failed to parse settings.json', ...snapshot('unreadable', 'absent') }, 422));

    await act(async () => { toggle('claude').click(); });
    await act(async () => { query('[data-testid="echo-agent-hooks-confirm-action"]')!.click(); });

    expect(query('[data-testid="echo-agent-hooks-claude-error"]')?.getAttribute('title')).toBe('Failed to parse settings.json');
  });
});
