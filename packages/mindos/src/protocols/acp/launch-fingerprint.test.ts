import { describe, expect, it } from 'vitest';
import type { AcpRegistryEntry } from './types.js';
import { acpLaunchFingerprint } from './launch-fingerprint.js';

/**
 * A pooled agent process keeps the environment, command and MCP servers it
 * was started with. The fingerprint captures exactly those, so a turn whose
 * launch configuration changed gets a fresh process instead of a stale one.
 */

const entry: AcpRegistryEntry = {
  id: 'gemini', name: 'Gemini', description: '', transport: 'binary', command: 'gemini', args: ['--acp'],
};
const base = { cwd: '/work', permissionMode: 'ask' as const, env: { GEMINI_API_KEY: 'k1' } };

describe('the ACP launch fingerprint', () => {
  it('is stable for the same launch configuration, regardless of key order', () => {
    expect(acpLaunchFingerprint(entry, { ...base, env: { A: '1', B: '2' } }))
      .toBe(acpLaunchFingerprint(entry, { ...base, env: { B: '2', A: '1' } }));
  });

  it('changes when an environment variable (an API key) changes', () => {
    expect(acpLaunchFingerprint(entry, base)).not.toBe(acpLaunchFingerprint(entry, { ...base, env: { GEMINI_API_KEY: 'k2' } }));
  });

  it('changes when the user overrides the agent command or its env', () => {
    const plain = acpLaunchFingerprint(entry, base);
    expect(acpLaunchFingerprint(entry, { ...base, overrides: { gemini: { command: '/opt/gemini' } } })).not.toBe(plain);
    expect(acpLaunchFingerprint(entry, { ...base, overrides: { gemini: { env: { HTTPS_PROXY: 'p' } } } })).not.toBe(plain);
  });

  it('ignores overrides for other agents', () => {
    expect(acpLaunchFingerprint(entry, { ...base, overrides: { codex: { command: '/x' } } })).toBe(acpLaunchFingerprint(entry, base));
  });

  it('changes when the inherited MCP servers change, and when inheritance is switched off', () => {
    const withMcp = { ...base, mcpConfig: { mcpServers: { mindos: { url: 'http://127.0.0.1:8567/mcp' } } } };
    const plain = acpLaunchFingerprint(entry, withMcp);
    expect(acpLaunchFingerprint(entry, { ...withMcp, mcpConfig: { mcpServers: { mindos: { url: 'http://127.0.0.1:9000/mcp' } } } })).not.toBe(plain);
    expect(acpLaunchFingerprint(entry, { ...withMcp, inheritMcpServers: false })).not.toBe(plain);
  });

  it('changes with the permission mode the client enforces', () => {
    expect(acpLaunchFingerprint(entry, base)).not.toBe(acpLaunchFingerprint(entry, { ...base, permissionMode: 'auto' }));
  });

  it('ignores per-turn details that do not reach the process: cwd, signal, timeouts', () => {
    expect(acpLaunchFingerprint(entry, base)).toBe(acpLaunchFingerprint(entry, {
      ...base, cwd: '/elsewhere', signal: new AbortController().signal, timeouts: { initialize: 5 },
    }));
  });

  it('treats a missing env and an empty env as the same launch', () => {
    const { env: _env, ...noEnv } = base;
    expect(acpLaunchFingerprint(entry, noEnv)).toBe(acpLaunchFingerprint(entry, { ...noEnv, env: {} }));
  });
});
