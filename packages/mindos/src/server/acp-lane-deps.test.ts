import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readMindosMcpConfig, withAcpHostSettings } from './acp-lane-deps.js';

/**
 * Every host opens ACP sessions with the user's settings layered on: their
 * per-agent overrides, the runtime env they chose to pass through, and their
 * MCP servers. The Product Server used to open bare sessions.
 */

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const noShell = () => undefined;

describe('withAcpHostSettings', () => {
  it('applies user overrides, passes chosen env keys through, and inherits MCP servers', () => {
    const mcp = { mcpServers: { notes: { command: 'notes-mcp' } } };
    const options = withAcpHostSettings('gemini', { cwd: '/w' }, {
      settings: {
        acpAgents: { gemini: { env: { GEMINI_API_KEY: 'from-override' } } },
        agentRuntimeEnv: { keys: ['HTTPS_PROXY', 'GEMINI_API_KEY'] },
      },
      mcpConfig: mcp,
      // Keys missing from the server's env are recovered from the login shell.
      baseEnv: {},
      readShellEnvValue: (key) => ({ HTTPS_PROXY: 'http://proxy', GEMINI_API_KEY: 'from-shell' } as Record<string, string>)[key],
    });

    expect(options).toMatchObject({
      cwd: '/w',
      overrides: { gemini: { env: { GEMINI_API_KEY: 'from-override' } } },
      mcpConfig: mcp,
      inheritMcpServers: true,
    });
    // The override owns GEMINI_API_KEY; the overlay must not shadow it.
    expect(options.env).toEqual({ HTTPS_PROXY: 'http://proxy' });
  });

  it('lets explicit caller options win over settings', () => {
    const options = withAcpHostSettings('gemini', {
      env: { HTTPS_PROXY: 'http://caller' },
      overrides: {},
      mcpConfig: null,
      inheritMcpServers: false,
    }, {
      settings: { agentRuntimeEnv: { keys: ['HTTPS_PROXY'] } },
      mcpConfig: { mcpServers: { x: { command: 'x' } } },
      baseEnv: {},
      readShellEnvValue: () => 'http://settings',
    });

    expect(options).toMatchObject({ env: { HTTPS_PROXY: 'http://caller' }, overrides: {}, mcpConfig: null, inheritMcpServers: false });
  });

  it('leaves MCP alone when the host does not hand it a config (bare process launches)', () => {
    const options = withAcpHostSettings('gemini', {}, { settings: {}, readShellEnvValue: noShell });
    expect(options).not.toHaveProperty('mcpConfig');
    expect(options).not.toHaveProperty('inheritMcpServers');
    expect(options.env).toEqual({});
  });
});

describe('readMindosMcpConfig', () => {
  function home(content?: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'mindos-acp-mcp-'));
    roots.push(dir);
    if (content !== undefined) {
      mkdirSync(join(dir, '.mindos'), { recursive: true });
      writeFileSync(join(dir, '.mindos', 'mcp.json'), content);
    }
    return dir;
  }

  it('reads ~/.mindos/mcp.json, accepting either server key spelling', () => {
    expect(readMindosMcpConfig(home('{"mcpServers":{"a":{"command":"a"}}}')).mcpServers).toEqual({ a: { command: 'a' } });
    expect(readMindosMcpConfig(home('{"mcp-servers":{"b":{"command":"b"}}}')).mcpServers).toEqual({ b: { command: 'b' } });
  });

  it('returns an empty config for a missing or corrupt file instead of failing the turn', () => {
    expect(readMindosMcpConfig(home())).toEqual({ mcpServers: {} });
    expect(readMindosMcpConfig(home('{not json'))).toEqual({ mcpServers: {} });
    expect(readMindosMcpConfig(home('null'))).toEqual({ mcpServers: {} });
  });
});
