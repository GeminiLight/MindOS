import { NextRequest } from 'next/server';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '../../app/api/echo/agent-hooks/route';

// Point both agents at temp dirs so these tests can never edit the
// developer's real ~/.claude/settings.json or ~/.codex/hooks.json.
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mindos-agent-hooks-route-'));
  mkdirSync(join(home, 'claude'));
  mkdirSync(join(home, 'codex'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'claude'));
  vi.stubEnv('CODEX_HOME', join(home, 'codex'));
  vi.stubEnv('MINDOS_CLI_PATH', '/opt/mindos/bin/cli.js');
  vi.stubEnv('MINDOS_BINARY_EXECUTOR', '');
  vi.stubEnv('MINDOS_NODE_BIN', '/usr/local/bin/node');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const post = (body: unknown) => POST(new NextRequest('http://localhost/api/echo/agent-hooks', {
  method: 'POST',
  body: typeof body === 'string' ? body : JSON.stringify(body),
}));
const states = (data: { agents: { agent: string; state: string }[] }) =>
  Object.fromEntries(data.agents.map((entry) => [entry.agent, entry.state]));

describe('/api/echo/agent-hooks', () => {
  it('reports both agents as off before anything is installed', async () => {
    const res = await GET();
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(states(data)).toEqual({ claude: 'absent', codex: 'absent' });
    expect(data.command).toBe('"/usr/local/bin/node" "/opt/mindos/bin/cli.js" echo --context');
  });

  it('will not write agent settings without explicit confirmation', async () => {
    const res = await post({ agent: 'codex', action: 'install' });

    expect(res.status).toBe(409);
    expect(existsSync(join(home, 'codex', 'hooks.json'))).toBe(false);
  });

  it('installs for the one agent asked for, then removes it', async () => {
    const installed = await post({ agent: 'codex', action: 'install', confirmed: true });
    expect(installed.status).toBe(200);
    expect(states(await installed.json())).toEqual({ claude: 'absent', codex: 'installed' });
    expect(readFileSync(join(home, 'codex', 'hooks.json'), 'utf-8')).toContain('echo --context');

    const removed = await post({ agent: 'codex', action: 'uninstall' });
    expect(states(await removed.json())).toEqual({ claude: 'absent', codex: 'absent' });
  });

  it('reports an agent that is not installed so the UI can hide it', async () => {
    rmSync(join(home, 'claude'), { recursive: true });
    expect(states(await (await GET()).json()).claude).toBe('agent-missing');
  });

  it('explains a settings file it refuses to edit, with the current state', async () => {
    writeFileSync(join(home, 'claude', 'settings.json'), '{ broken');

    const res = await post({ agent: 'claude', action: 'install', confirmed: true });
    const data = await res.json();

    expect(res.status).toBe(422);
    expect(data.error).toMatch(/parse/i);
    expect(states(data).claude).toBe('unreadable');
    expect(readFileSync(join(home, 'claude', 'settings.json'), 'utf-8')).toBe('{ broken');
  });

  it.each([
    [{ agent: 'cursor', action: 'install', confirmed: true }, /agent/],
    [{ agent: 'claude', action: 'enable' }, /action/],
    ['not json', /JSON/],
  ])('rejects a malformed request: %j', async (body, message) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(message);
  });
});
