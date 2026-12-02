import { describe, it, expect } from 'vitest';
import {
  resolveAgentCommand,
  parseAcpAgentOverrides,
  findUserOverride,
  AGENT_DESCRIPTORS,
  AGENT_ALIASES,
  resolveAlias,
  getDescriptorBinary,
  getDescriptorInstallCmd,
  getDetectableAgents,
  getConfiguredDetectableAgents,
  resolveConfiguredAcpAgentEntry,
} from './agent-descriptors';
import type { AcpRegistryEntry } from './types';

/* ── resolveAgentCommand ─────────────────────────────────────────────── */

describe('resolveAgentCommand', () => {
  const fakeRegistry: AcpRegistryEntry = {
    id: 'test-agent',
    name: 'Test Agent',
    description: 'A test agent',
    transport: 'npx',
    command: '@test/agent',
    args: ['--flag'],
  };

  it('uses user override when command is set', () => {
    const result = resolveAgentCommand('gemini', fakeRegistry, { command: '/custom/gemini', args: ['--my-flag'] });
    expect(result.source).toBe('user-override');
    expect(result.cmd).toBe('/custom/gemini');
    expect(result.args).toEqual(['--my-flag']);
    expect(result.enabled).toBe(true);
  });

  it('uses user override args with descriptor command', () => {
    const result = resolveAgentCommand('gemini', fakeRegistry, { args: ['--custom-flag'] });
    expect(result.source).toBe('user-override');
    expect(result.cmd).toBe('gemini'); // from descriptor
    expect(result.args).toEqual(['--custom-flag']);
  });

  it('falls back to descriptor when no override', () => {
    const result = resolveAgentCommand('gemini', fakeRegistry);
    expect(result.source).toBe('descriptor');
    expect(result.cmd).toBe('gemini');
    expect(result.args).toEqual(['--acp']);
  });

  it('falls back to registry for unknown agent', () => {
    const result = resolveAgentCommand('unknown-agent', fakeRegistry);
    expect(result.source).toBe('registry');
    expect(result.cmd).toBe('npx');
    expect(result.args).toEqual(['--yes', '@test/agent', '--flag']);
  });

  it('falls back to agentId when nothing matches', () => {
    const result = resolveAgentCommand('totally-unknown');
    expect(result.source).toBe('registry');
    expect(result.cmd).toBe('totally-unknown');
    expect(result.args).toEqual([]);
  });

  it('respects enabled=false', () => {
    const result = resolveAgentCommand('gemini', fakeRegistry, { enabled: false });
    expect(result.enabled).toBe(false);
  });

  it('passes through env from user override', () => {
    const result = resolveAgentCommand('gemini', fakeRegistry, { env: { FOO: 'bar' } });
    expect(result.env).toEqual({ FOO: 'bar' });
  });

  it('resolves codebuddy-code correctly', () => {
    const result = resolveAgentCommand('codebuddy-code');
    expect(result.source).toBe('descriptor');
    expect(result.cmd).toBe('codebuddy');
    expect(result.args).toEqual(['--acp']);
  });

  it('resolves claude-acp correctly', () => {
    const result = resolveAgentCommand('claude-acp');
    expect(result.source).toBe('descriptor');
    expect(result.cmd).toBe('npx');
    expect(result.args).toContain('@agentclientprotocol/claude-agent-acp@0.101.0');
  });

  it('resolves Codex ACP through the ACP adapter wrapper', () => {
    const result = resolveAgentCommand('codex-acp');
    expect(result.source).toBe('descriptor');
    expect(result.cmd).toBe('npx');
    expect(result.args).toContain('@agentclientprotocol/codex-acp@2.6.0');
  });

  it('pins every npx-launched official adapter to an exact version', () => {
    for (const id of ['claude', 'codex-acp']) {
      const spec = resolveAgentCommand(id).args.find((arg) => arg.startsWith('@agentclientprotocol/'));
      expect(spec, id).toMatch(/^@agentclientprotocol\/[a-z-]+@\d+\.\d+\.\d+$/);
    }
  });

  it('resolves Kimi through its ACP stdio subcommand', () => {
    const result = resolveAgentCommand('kimi');
    expect(result.source).toBe('descriptor');
    expect(result.cmd).toBe('kimi');
    expect(result.args).toEqual(['acp']);
  });

  it('resolves OpenCode through its ACP stdio subcommand', () => {
    const result = resolveAgentCommand('opencode');
    expect(result.source).toBe('descriptor');
    expect(result.cmd).toBe('opencode');
    expect(result.args).toEqual(['acp']);
  });

  it('resolves Qwen Code through its ACP flag', () => {
    const result = resolveAgentCommand('qwen-code');
    expect(result.source).toBe('descriptor');
    expect(result.cmd).toBe('qwen');
    expect(result.args).toEqual(['--acp']);
  });
});

/* ── parseAcpAgentOverrides ──────────────────────────────────────────── */

describe('parseAcpAgentOverrides', () => {
  it('returns undefined for null', () => {
    expect(parseAcpAgentOverrides(null)).toBeUndefined();
  });

  it('returns undefined for non-object', () => {
    expect(parseAcpAgentOverrides('string')).toBeUndefined();
    expect(parseAcpAgentOverrides(42)).toBeUndefined();
  });

  it('returns undefined for empty array', () => {
    expect(parseAcpAgentOverrides([])).toBeUndefined();
  });

  it('returns undefined for empty object', () => {
    expect(parseAcpAgentOverrides({})).toBeUndefined();
  });

  it('parses valid config with command', () => {
    const result = parseAcpAgentOverrides({ 'gemini': { command: '/usr/local/bin/gemini' } });
    expect(result).toEqual({ 'gemini': { command: '/usr/local/bin/gemini' } });
  });

  it('parses custom ACP adapter metadata', () => {
    const result = parseAcpAgentOverrides({
      'my-agent': {
        name: 'My Agent',
        description: 'Local ACP adapter',
        command: 'my-agent',
        args: ['--acp', '--verbose'],
        detectCommands: ['my-agent', 'my-agent-beta', 'my-agent'],
        presenceDirs: ['~/.my-agent/'],
        installCmd: 'npm install -g my-agent',
        adapterMetadata: {
          healthCheck: {
            command: 'my-agent doctor',
            timeoutMs: 4500.9,
            summary: 'Runs the custom adapter self-check.',
            env: { SECRET_TOKEN: 'must-not-pass' },
          },
          commands: [
            { name: 'review', description: 'Review the active workspace.' },
            { name: 'review', description: 'duplicate is allowed by adapter order' },
            { name: '', description: 'ignored' },
            { name: 42 },
          ],
          output: {
            kinds: ['diff', 'artifact', 'token'],
            fileChanges: true,
            artifacts: true,
            env: { SECRET_TOKEN: 'must-not-pass' },
          },
          env: { API_KEY: 'must-not-pass' },
        },
      },
    });
    expect(result).toEqual({
      'my-agent': {
        name: 'My Agent',
        description: 'Local ACP adapter',
        command: 'my-agent',
        args: ['--acp', '--verbose'],
        detectCommands: ['my-agent', 'my-agent-beta'],
        presenceDirs: ['~/.my-agent/'],
        installCmd: 'npm install -g my-agent',
        adapterMetadata: {
          healthCheck: {
            command: 'my-agent doctor',
            timeoutMs: 4500,
            summary: 'Runs the custom adapter self-check.',
          },
          commands: [
            { name: 'review', description: 'Review the active workspace.' },
            { name: 'review', description: 'duplicate is allowed by adapter order' },
          ],
          output: {
            kinds: ['artifact', 'diff', 'text'],
            fileChanges: true,
            artifacts: true,
          },
        },
      },
    });
  });

  it('parses AionUI-style top-level ACP capability declarations without secrets', () => {
    const result = parseAcpAgentOverrides({
      'adapter-pack-agent': {
        name: 'Adapter Pack Agent',
        cliCommand: 'adapter-pack-agent',
        acpArgs: ['--acp'],
        connectionType: 'cli',
        authRequired: true,
        supportsStreaming: true,
        models: [
          'cheap-model',
          { id: 'fast-model', label: 'Fast Model', description: 'Low cost model.' },
          { value: 'smart-model', name: 'Smart Model' },
          { id: '' },
        ],
        promptCapabilities: { image: true, audio: false, embeddedContext: true, ignored: true },
        mcpCapabilities: { stdio: true, http: true, sse: false, headers: true },
        sessionCapabilities: { loadSession: true, list: true, resume: false, fork: true, close: true },
        outputKinds: ['text', 'diff', 'artifact', 'token'],
        fileChanges: true,
        artifacts: true,
        healthCheck: {
          versionCommand: 'adapter-pack-agent --version',
          timeout: 3000,
          summary: 'Runs adapter pack diagnostics.',
          env: { API_KEY: 'must-not-pass' },
        },
        commands: [
          { name: 'plan', description: 'Create an implementation plan.' },
        ],
        apiKeyFields: ['API_KEY'],
        env: { API_KEY: 'allowed-launch-env-but-not-adapter-metadata' },
      },
    });

    expect(result).toEqual({
      'adapter-pack-agent': {
        name: 'Adapter Pack Agent',
        command: 'adapter-pack-agent',
        args: ['--acp'],
        detectCommands: ['adapter-pack-agent'],
        env: { API_KEY: 'allowed-launch-env-but-not-adapter-metadata' },
        adapterMetadata: {
          connectionType: 'cli',
          authRequired: true,
          supportsStreaming: true,
          models: [
            { id: 'cheap-model', label: 'cheap-model' },
            { id: 'fast-model', label: 'Fast Model', description: 'Low cost model.' },
            { id: 'smart-model', label: 'Smart Model' },
          ],
          promptCapabilities: { image: true, audio: false, embeddedContext: true },
          mcpCapabilities: { stdio: true, http: true, sse: false },
          sessionCapabilities: { loadSession: true, list: true, resume: false, fork: true, close: true },
          output: {
            kinds: ['artifact', 'diff', 'text'],
            fileChanges: true,
            artifacts: true,
          },
          healthCheck: {
            command: 'adapter-pack-agent --version',
            timeoutMs: 3000,
            summary: 'Runs adapter pack diagnostics.',
          },
          commands: [
            { name: 'plan', description: 'Create an implementation plan.' },
          ],
        },
      },
    });
    expect(JSON.stringify(result?.['adapter-pack-agent'].adapterMetadata)).not.toContain('API_KEY');
    expect(JSON.stringify(result?.['adapter-pack-agent'].adapterMetadata)).not.toContain('must-not-pass');
  });

  it('parses AionUI extension contributes.acpAdapters manifests', () => {
    const result = parseAcpAgentOverrides({
      name: 'example-acp-adapter',
      contributes: {
        acpAdapters: [
          {
            id: 'ext-buddy',
            name: 'ext-buddy',
            description: 'Extension-provided ACP adapter',
            connectionType: 'cli',
            cliCommand: 'codebuddy',
            defaultCliPath: 'npx @tencent-ai/codebuddy-code',
            acpArgs: ['--acp'],
            authRequired: true,
            supportsStreaming: false,
            models: ['demo-model'],
            outputCapabilities: {
              kinds: ['artifact'],
              fileChanges: true,
              branches: true,
              env: { SECRET_TOKEN: 'must-not-pass' },
            },
            healthCheck: {
              versionCommand: 'codebuddy --version',
              timeout: 3000,
            },
            apiKeyFields: [
              { key: 'CODEBUDDY_TOKEN', label: 'Token', type: 'password', required: true },
            ],
          },
          { id: '', cliCommand: 'ignored' },
          'not-an-adapter',
        ],
      },
    });

    expect(result).toEqual({
      'ext-buddy': {
        name: 'ext-buddy',
        description: 'Extension-provided ACP adapter',
        command: 'codebuddy',
        args: ['--acp'],
        detectCommands: ['codebuddy'],
        adapterMetadata: {
          connectionType: 'cli',
          authRequired: true,
          supportsStreaming: false,
          models: [{ id: 'demo-model', label: 'demo-model' }],
          output: {
            kinds: ['artifact', 'branch', 'diff', 'text'],
            fileChanges: true,
            branches: true,
          },
          healthCheck: {
            command: 'codebuddy --version',
            timeoutMs: 3000,
          },
        },
      },
    });
    expect(JSON.stringify(result)).not.toContain('CODEBUDDY_TOKEN');
  });

  it('parses AionUI acp-adapters arrays directly', () => {
    const result = parseAcpAgentOverrides([
      {
        id: 'hello-stdio-agent',
        name: 'Hello Stdio Agent',
        connectionType: 'stdio',
        cliCommand: 'echo',
        defaultCliPath: 'echo',
        acpArgs: ['--acp'],
        supportsStreaming: true,
        models: ['demo-model'],
      },
    ]);

    expect(result).toEqual({
      'hello-stdio-agent': {
        name: 'Hello Stdio Agent',
        command: 'echo',
        args: ['--acp'],
        detectCommands: ['echo'],
        adapterMetadata: {
          connectionType: 'stdio',
          supportsStreaming: true,
          models: [{ id: 'demo-model', label: 'demo-model' }],
        },
      },
    });
  });

  it('parses valid config with args', () => {
    const result = parseAcpAgentOverrides({ 'gemini': { args: ['--acp', '--verbose'] } });
    expect(result).toEqual({ 'gemini': { args: ['--acp', '--verbose'] } });
  });

  it('parses enabled=false', () => {
    const result = parseAcpAgentOverrides({ 'gemini': { enabled: false } });
    expect(result).toEqual({ 'gemini': { enabled: false } });
  });

  it('filters non-string args', () => {
    const result = parseAcpAgentOverrides({ 'gemini': { args: ['--ok', 42, null, '--fine'] } });
    expect(result!['gemini'].args).toEqual(['--ok', '--fine']);
  });

  it('parses env vars', () => {
    const result = parseAcpAgentOverrides({ 'gemini': { env: { API_KEY: 'abc' } } });
    expect(result).toEqual({ 'gemini': { env: { API_KEY: 'abc' } } });
  });

  it('filters unsafe env var names from parsed overrides', () => {
    const result = parseAcpAgentOverrides({
      'gemini': {
        env: {
          API_KEY: 'abc',
          'bad key': 'bad',
          ['__proto__']: 'pollute',
          constructor: 'ctor',
          NUMBER_VALUE: 123,
        },
      },
    });
    expect(result).toEqual({ 'gemini': { env: { API_KEY: 'abc' } } });
    expect(({} as Record<string, unknown>).pollute).toBeUndefined();
  });

  it('skips invalid entries', () => {
    const result = parseAcpAgentOverrides({ 'good': { command: 'x' }, 'bad': 'not-an-object' });
    expect(result).toEqual({ 'good': { command: 'x' } });
  });

  it('skips unsafe agent ids while parsing overrides', () => {
    const result = parseAcpAgentOverrides({
      '__proto__': { command: 'bad' },
      'bad id': { command: 'bad' },
      'good-id': { command: 'ok' },
    });
    expect(result).toEqual({ 'good-id': { command: 'ok' } });
    expect(({} as Record<string, unknown>).command).toBeUndefined();
  });

  it('trims command whitespace', () => {
    const result = parseAcpAgentOverrides({ 'gemini': { command: '  /usr/bin/gemini  ' } });
    expect(result!['gemini'].command).toBe('/usr/bin/gemini');
  });

  it('ignores empty command', () => {
    const result = parseAcpAgentOverrides({ 'gemini': { command: '   ' } });
    expect(result).toBeUndefined();
  });
});

/* ── Helpers ──────────────────────────────────────────────────────────── */

describe('getDescriptorBinary', () => {
  it('returns binary for known agent', () => {
    expect(getDescriptorBinary('codebuddy-code')).toBe('codebuddy');
    expect(getDescriptorBinary('gemini')).toBe('gemini');
    expect(getDescriptorBinary('claude-acp')).toBe('claude');
  });

  it('returns undefined for unknown agent', () => {
    expect(getDescriptorBinary('nonexistent')).toBeUndefined();
  });
});

describe('getDescriptorInstallCmd', () => {
  it('returns install command for known agent', () => {
    expect(getDescriptorInstallCmd('gemini')).toBe('npm install -g @google/gemini-cli');
  });

  it('returns undefined for agent without install command', () => {
    expect(getDescriptorInstallCmd('cursor')).toBeUndefined();
  });
});

/* ── AGENT_DESCRIPTORS consistency ───────────────────────────────────── */

describe('AGENT_DESCRIPTORS', () => {
  it('all entries have required fields', () => {
    for (const [id, desc] of Object.entries(AGENT_DESCRIPTORS)) {
      expect(desc.binary, `${id} missing binary`).toBeTruthy();
      expect(desc.cmd, `${id} missing cmd`).toBeTruthy();
      expect(Array.isArray(desc.args), `${id} args not array`).toBe(true);
    }
  });

  it('has entries for all critical canonical agents', () => {
    const canonical = ['gemini', 'claude', 'codebuddy-code', 'codex-acp'];
    for (const id of canonical) {
      expect(AGENT_DESCRIPTORS[id], `missing descriptor for ${id}`).toBeDefined();
    }
  });

  it('has no duplicate entries (aliases in AGENT_ALIASES instead)', () => {
    const binaries = Object.values(AGENT_DESCRIPTORS).map(d => d.binary);
    const uniqueBinaries = new Set(binaries);
    expect(binaries.length).toBe(uniqueBinaries.size);
  });

  it('does not advertise the Pi CLI as a built-in ACP adapter', () => {
    expect(AGENT_DESCRIPTORS.pi).toBeUndefined();
  });

  it('includes Windows APPDATA presence directories for VS Code-family agents', () => {
    expect(AGENT_DESCRIPTORS['cline'].presenceDirs).toContain('%APPDATA%/Code/User/globalStorage/saoudrizwan.claude-dev/');
  });
});

/* ── Aliases ──────────────────────────────────────────────────────────── */

describe('resolveAlias', () => {
  it('resolves known aliases to canonical IDs', () => {
    expect(resolveAlias('gemini-cli')).toBe('gemini');
    expect(resolveAlias('claude-code')).toBe('claude');
    expect(resolveAlias('claude-acp')).toBe('claude');
    expect(resolveAlias('codebuddy')).toBe('codebuddy-code');
    expect(resolveAlias('codex')).toBe('codex-acp');
  });

  it('returns canonical IDs unchanged', () => {
    expect(resolveAlias('gemini')).toBe('gemini');
    expect(resolveAlias('claude')).toBe('claude');
    expect(resolveAlias('codebuddy-code')).toBe('codebuddy-code');
  });

  it('returns unknown IDs unchanged', () => {
    expect(resolveAlias('totally-unknown')).toBe('totally-unknown');
  });

  it('all aliases point to existing descriptors', () => {
    for (const [alias, canonical] of Object.entries(AGENT_ALIASES)) {
      expect(AGENT_DESCRIPTORS[canonical], `alias ${alias} → ${canonical} not in AGENT_DESCRIPTORS`).toBeDefined();
    }
  });
});

/* ── findUserOverride ────────────────────────────────────────────────── */

describe('findUserOverride', () => {
  const overrides = {
    'gemini': { command: '/usr/bin/gemini' },
    'gemini-cli': { command: '/custom/gemini-cli' },
    'codebuddy': { args: ['--custom'] },
  };

  it('finds by direct ID', () => {
    expect(findUserOverride('gemini', overrides)).toEqual({ command: '/usr/bin/gemini' });
  });

  it('finds by alias → canonical (alias ID in overrides, canonical ID queried)', () => {
    expect(findUserOverride('codebuddy-code', overrides)?.args).toEqual(['--custom']);
  });

  it('finds by canonical → alias (canonical ID in overrides, alias ID queried)', () => {
    expect(findUserOverride('gemini-cli', overrides)).toEqual({ command: '/custom/gemini-cli' });
  });

  it('prefers direct match over alias resolution', () => {
    const result = findUserOverride('gemini', overrides);
    expect(result?.command).toBe('/usr/bin/gemini');
  });

  it('returns undefined for unknown agent', () => {
    expect(findUserOverride('totally-unknown', overrides)).toBeUndefined();
  });

  it('returns undefined when no overrides', () => {
    expect(findUserOverride('gemini', undefined)).toBeUndefined();
  });
});

/* ── getDetectableAgents ─────────────────────────────────────────────── */

describe('getDetectableAgents', () => {
  it('returns all canonical agents', () => {
    const agents = getDetectableAgents();
    expect(agents.length).toBe(Object.keys(AGENT_DESCRIPTORS).length);
  });

  it('each agent has required detection fields', () => {
    for (const agent of getDetectableAgents()) {
      expect(agent.id).toBeTruthy();
      expect(agent.name).toBeTruthy();
      expect(agent.binary).toBeTruthy();
    }
  });

  it('has no duplicate binaries', () => {
    const agents = getDetectableAgents();
    const binaries = agents.map(a => a.binary);
    const unique = new Set(binaries);
    expect(binaries.length).toBe(unique.size);
  });

  it('appends enabled user-configured custom ACP agents', () => {
    const agents = getDetectableAgents({
      'my-agent': {
        name: 'My Agent',
        command: 'my-agent',
        args: ['--acp'],
        detectCommands: ['my-agent-beta'],
        description: 'Custom local ACP agent',
        adapterMetadata: {
          commands: [{ name: 'plan', description: 'Create a plan.' }],
        },
      },
      'disabled-agent': {
        command: 'disabled-agent',
        enabled: false,
      },
      'gemini': {
        name: 'Renamed Gemini',
        command: 'gemini-custom',
      },
    });

    expect(agents).toContainEqual(expect.objectContaining({
      id: 'my-agent',
      name: 'My Agent',
      binary: 'my-agent-beta',
      detectCommands: ['my-agent-beta'],
      adapterMetadata: {
        commands: [{ name: 'plan', description: 'Create a plan.' }],
      },
      source: 'user-config',
    }));
    expect(agents.some((agent) => agent.id === 'disabled-agent')).toBe(false);
    expect(agents.filter((agent) => agent.id === 'gemini')).toHaveLength(1);
  });
});

describe('getConfiguredDetectableAgents', () => {
  it('returns only custom agents with a command', () => {
    expect(getConfiguredDetectableAgents({
      'custom-acp': { command: 'custom-acp', name: 'Custom ACP' },
      'no-command': { name: 'No command' },
      'claude': { command: 'claude-custom' },
    })).toEqual([
      expect.objectContaining({
        id: 'custom-acp',
        name: 'Custom ACP',
        binary: 'custom-acp',
        source: 'user-config',
      }),
    ]);
  });
});

describe('resolveConfiguredAcpAgentEntry', () => {
  it('creates a registry entry for a custom configured ACP agent', () => {
    expect(resolveConfiguredAcpAgentEntry('my-agent', {
      'my-agent': {
        name: 'My Agent',
        description: 'Custom ACP',
        command: 'my-agent',
        args: ['--acp'],
        env: { MY_AGENT_TOKEN: 'secret' },
      },
    })).toEqual({
      id: 'my-agent',
      name: 'My Agent',
      description: 'Custom ACP',
      transport: 'stdio',
      command: 'my-agent',
      args: ['--acp'],
      env: { MY_AGENT_TOKEN: 'secret' },
    });
  });

  it('does not shadow built-in descriptors or disabled custom agents', () => {
    expect(resolveConfiguredAcpAgentEntry('gemini', {
      gemini: { command: 'gemini-custom' },
    })).toBeNull();
    expect(resolveConfiguredAcpAgentEntry('my-agent', {
      'my-agent': { command: 'my-agent', enabled: false },
    })).toBeNull();
  });
});
