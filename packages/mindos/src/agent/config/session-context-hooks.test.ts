import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SESSION_CONTEXT_AGENTS,
  buildSessionContextCommand,
  resolveSessionContextInvocation,
  getSessionContextHookStatus,
  installSessionContextHook,
  sessionContextHookPath,
  uninstallSessionContextHook,
  type SessionContextHookOptions,
} from './session-context-hooks.js';

const INVOCATION = ['/usr/local/bin/node', '/opt/mindos/bin/cli.js'];
const COMMAND = '"/usr/local/bin/node" "/opt/mindos/bin/cli.js" echo --context';

describe('session-start hooks that hand MindOS rules to Claude Code and Codex', () => {
  let home: string;
  let options: SessionContextHookOptions;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'mindos-hooks-'));
    mkdirSync(join(home, '.claude'));
    mkdirSync(join(home, '.codex'));
    options = { homeDir: home, env: {}, invocation: INVOCATION };
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const read = (path: string) => JSON.parse(readFileSync(path, 'utf-8'));
  const sessionStart = (agent: 'claude' | 'codex') => read(sessionContextHookPath(agent, options)).hooks.SessionStart;

  describe('the command', () => {
    it('quotes every path so a space in a directory name cannot split it', () => {
      expect(buildSessionContextCommand(['/Users/a b/node', '/x/cli.js'])).toBe('"/Users/a b/node" "/x/cli.js" echo --context');
    });

    it('runs a single-binary build directly', () => {
      expect(buildSessionContextCommand(['/Applications/MindOS.app/mindos'])).toBe('"/Applications/MindOS.app/mindos" echo --context');
    });

    it.each([[[]], [['']], [['/a"b']], [['relative/node', '/x/cli.js']]])('refuses an invocation it cannot quote safely: %j', (invocation) => {
      expect(() => buildSessionContextCommand(invocation)).toThrow();
    });
  });

  describe('which MindOS the hook starts', () => {
    it('prefers a single-binary build, which needs no separate Node', () => {
      expect(resolveSessionContextInvocation({ env: { MINDOS_BINARY_EXECUTOR: '/bin/mindos' }, execPath: '/n', cliPath: '/c' })).toEqual(['/bin/mindos']);
    });

    it('uses the Node that mindos start handed to the server, then the current one', () => {
      expect(resolveSessionContextInvocation({ env: { MINDOS_NODE_BIN: '/nvm/node' }, execPath: '/n', cliPath: '/c' })).toEqual(['/nvm/node', '/c']);
      expect(resolveSessionContextInvocation({ env: {}, execPath: '/n', cliPath: '/c' })).toEqual(['/n', '/c']);
    });
  });

  describe('where the hooks live', () => {
    it('uses each agent\'s user-level file', () => {
      expect(sessionContextHookPath('claude', options)).toBe(join(home, '.claude', 'settings.json'));
      expect(sessionContextHookPath('codex', options)).toBe(join(home, '.codex', 'hooks.json'));
    });

    it('follows CLAUDE_CONFIG_DIR and CODEX_HOME when the user moved their config', () => {
      const env = { CLAUDE_CONFIG_DIR: join(home, 'cc'), CODEX_HOME: join(home, 'cx') };
      expect(sessionContextHookPath('claude', { ...options, env })).toBe(join(home, 'cc', 'settings.json'));
      expect(sessionContextHookPath('codex', { ...options, env })).toBe(join(home, 'cx', 'hooks.json'));
    });
  });

  describe.each(SESSION_CONTEXT_AGENTS)('installing for %s', (agent) => {
    it('creates the hook when the file does not exist yet', () => {
      const result = installSessionContextHook(agent, options);

      expect(result.changed).toBe(true);
      const [group] = sessionStart(agent);
      expect(group.matcher).toBe('startup|resume|clear|compact');
      expect(group.hooks).toEqual([expect.objectContaining({ type: 'command', command: COMMAND })]);
      expect(getSessionContextHookStatus(agent, options).state).toBe('installed');
    });

    it('is a no-op the second time, leaving the file byte-identical', () => {
      installSessionContextHook(agent, options);
      const before = readFileSync(sessionContextHookPath(agent, options), 'utf-8');

      expect(installSessionContextHook(agent, options).changed).toBe(false);
      expect(readFileSync(sessionContextHookPath(agent, options), 'utf-8')).toBe(before);
    });

    it('keeps the user\'s other hooks, settings and comments', () => {
      const path = sessionContextHookPath(agent, options);
      writeFileSync(path, [
        '{',
        '  // my own notes',
        '  "model": "keep-me",',
        '  "hooks": {',
        '    "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "audit.sh" }] }],',
        '    "SessionStart": [{ "matcher": "startup", "hooks": [{ "type": "command", "command": "hello.sh" }] }]',
        '  }',
        '}',
        '',
      ].join('\n'));

      installSessionContextHook(agent, options);

      const text = readFileSync(path, 'utf-8');
      expect(text).toContain('// my own notes');
      const value = JSON.parse(text.replace(/^\s*\/\/.*$/m, ''));
      expect(value.model).toBe('keep-me');
      expect(value.hooks.PreToolUse[0].hooks[0].command).toBe('audit.sh');
      expect(value.hooks.SessionStart.map((group: { hooks: { command: string }[] }) => group.hooks[0].command)).toEqual(['hello.sh', COMMAND]);
    });

    it('replaces an outdated MindOS hook instead of adding a second one', () => {
      installSessionContextHook(agent, { ...options, invocation: ['/old/node', '/old/cli.js'] });
      expect(getSessionContextHookStatus(agent, options).state).toBe('stale');

      expect(installSessionContextHook(agent, options).changed).toBe(true);

      const commands = sessionStart(agent).flatMap((group: { hooks: { command: string }[] }) => group.hooks.map((hook) => hook.command));
      expect(commands).toEqual([COMMAND]);
    });

    it('refuses to touch a file it cannot parse, rather than overwrite it', () => {
      const path = sessionContextHookPath(agent, options);
      writeFileSync(path, '{ "hooks": ');

      expect(() => installSessionContextHook(agent, options)).toThrow(/parse/i);
      expect(readFileSync(path, 'utf-8')).toBe('{ "hooks": ');
      expect(getSessionContextHookStatus(agent, options).state).toBe('unreadable');
    });

    it('refuses when hooks.SessionStart is not the list the agent expects', () => {
      const path = sessionContextHookPath(agent, options);
      writeFileSync(path, '{ "hooks": { "SessionStart": "nope" } }\n');

      expect(() => installSessionContextHook(agent, options)).toThrow(/SessionStart/);
      expect(readFileSync(path, 'utf-8')).toBe('{ "hooks": { "SessionStart": "nope" } }\n');
    });

    it('refuses when the agent is not installed, instead of creating its config directory', () => {
      rmSync(join(home, agent === 'claude' ? '.claude' : '.codex'), { recursive: true });

      expect(getSessionContextHookStatus(agent, options).state).toBe('agent-missing');
      expect(() => installSessionContextHook(agent, options)).toThrow(/not found/i);
      expect(existsSync(sessionContextHookPath(agent, options))).toBe(false);
    });

    it('uninstall removes only the MindOS hook and the group it leaves empty', () => {
      const path = sessionContextHookPath(agent, options);
      writeFileSync(path, JSON.stringify({
        hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'hello.sh' }] }] },
      }));
      installSessionContextHook(agent, options);

      expect(uninstallSessionContextHook(agent, options).changed).toBe(true);

      expect(read(path).hooks.SessionStart).toEqual([{ matcher: 'startup', hooks: [{ type: 'command', command: 'hello.sh' }] }]);
      expect(getSessionContextHookStatus(agent, options).state).toBe('absent');
    });

    it('uninstall leaves no empty hooks object behind when MindOS was the only hook', () => {
      installSessionContextHook(agent, options);
      uninstallSessionContextHook(agent, options);

      const value = read(sessionContextHookPath(agent, options));
      expect(value.hooks).toBeUndefined();
    });

    it('uninstall is a no-op when nothing was installed, and does not create the file', () => {
      expect(uninstallSessionContextHook(agent, options).changed).toBe(false);
      expect(existsSync(sessionContextHookPath(agent, options))).toBe(false);
    });

    it('also removes a MindOS hook a user merged into a group with their own hooks', () => {
      const path = sessionContextHookPath(agent, options);
      writeFileSync(path, JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'hello.sh' }, { type: 'command', command: 'mindos echo --context' }] }] },
      }));
      expect(getSessionContextHookStatus(agent, options).state).toBe('stale');

      uninstallSessionContextHook(agent, options);

      expect(read(path).hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: 'hello.sh' }] }]);
    });
  });

  it('tells Codex users what is loading, since Codex shows a status line for hooks', () => {
    installSessionContextHook('codex', options);
    expect(sessionStart('codex')[0].hooks[0].statusMessage).toMatch(/MindOS/);
  });

  it('reports each agent independently', () => {
    installSessionContextHook('claude', options);

    expect(getSessionContextHookStatus('claude', options).state).toBe('installed');
    expect(getSessionContextHookStatus('codex', options).state).toBe('absent');
  });
});
