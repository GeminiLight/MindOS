import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The `mindos` command shim builders, shared by the CLI and MindOS Desktop.
 * Ported from packages/desktop/src/install-cli-shim.test.ts when Desktop's
 * copy became the shared one.
 */

const desktop = { owner: 'desktop' as const };

describe('cli shim scripts', () => {
  it('escapes only % in quoted set values (carets and bangs are literal without delayed expansion)', async () => {
    const { escapeCmdSetValue } = await import('./cli-shim.js');

    expect(escapeCmdSetValue('C:\\Users\\A%TEMP%^B!C\\cli.js')).toBe(
      'C:\\Users\\A%%TEMP%%^B!C\\cli.js',
    );
    expect(() => escapeCmdSetValue('C:\\bad"quote')).toThrow();
  });

  it('expresses home-relative paths via %USERPROFILE% so the .cmd stays pure ASCII', async () => {
    const { toCmdUserProfilePath, buildWindowsCmdShimScript } = await import('./cli-shim.js');
    const home = 'C:\\Users\\张三';

    expect(toCmdUserProfilePath('C:\\Users\\张三\\.mindos\\runtime\\bin\\cli.js', home)).toBe(
      '%USERPROFILE%\\.mindos\\runtime\\bin\\cli.js',
    );
    // Non-home paths stay absolute (documented residual risk for non-ASCII)
    expect(toCmdUserProfilePath('D:\\dev\\mindos\\bin\\cli.js', home)).toBe('D:\\dev\\mindos\\bin\\cli.js');
    // A sibling prefix (C:\Users\张三丰) must NOT be treated as inside home
    expect(toCmdUserProfilePath('C:\\Users\\张三丰\\cli.js', home)).toBe('C:\\Users\\张三丰\\cli.js');

    const script = buildWindowsCmdShimScript('C:\\Users\\张三\\.mindos\\runtime\\bin\\cli.js', home, desktop);
    // eslint-disable-next-line no-control-regex
    expect(/^[\x00-\x7F]*$/.test(script), 'cmd shim must be pure ASCII for a home-relative CLI').toBe(true);
    expect(script).toContain('%USERPROFILE%\\.mindos\\runtime\\bin\\cli.js');
  });

  it('keeps delayed expansion disabled so user arguments containing ! survive %*', async () => {
    const { buildWindowsCmdShimScript } = await import('./cli-shim.js');
    const script = buildWindowsCmdShimScript('C:\\Users\\u\\.mindos\\runtime\\bin\\cli.js', 'C:\\Users\\u', desktop);

    expect(script).toContain('setlocal disabledelayedexpansion');
    expect(script).not.toContain('enabledelayedexpansion');
    expect(script).not.toContain('!CLI!');
    expect(script).not.toContain('!ERRORLEVEL!');
    // errorlevel must be read on its own line (parse-time expansion after the command line completes)
    expect(script).toContain('exit /b %errorlevel%');
    expect(script).toContain('\r\n'); // .cmd needs CRLF
    const versionChecks = script.split('\r\n').filter((line) => line.includes('process.versions.node'));
    expect(versionChecks).toHaveLength(2);
    for (const line of versionChecks) {
      expect(line).not.toContain('^>');
      expect(line).not.toContain('^|');
      expect(line).not.toContain('^&');
    }
  });

  it('falls back to a compatible PATH node when the private runtime is stale', async () => {
    if (process.platform === 'win32') return;
    const { buildUnixShimScript } = await import('./cli-shim.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { spawnSync } = await import('node:child_process');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mindos-cli-node-fallback-'));
    const pathBin = path.join(home, 'path-bin');
    const privateBin = path.join(home, '.mindos', 'node', 'bin');
    const cli = path.join(home, 'cli.js');
    const shim = path.join(home, 'mindos');
    fs.mkdirSync(pathBin, { recursive: true });
    fs.mkdirSync(privateBin, { recursive: true });
    fs.writeFileSync(cli, '// test cli');
    fs.writeFileSync(path.join(privateBin, 'node'), '#!/bin/sh\nif [ "$1" = "-e" ]; then exit 1; fi\necho private\n', { mode: 0o755 });
    fs.writeFileSync(path.join(pathBin, 'node'), '#!/bin/sh\nif [ "$1" = "-e" ]; then exit 0; fi\necho path\n', { mode: 0o755 });
    fs.writeFileSync(shim, buildUnixShimScript(cli, desktop), { mode: 0o755 });

    try {
      const result = spawnSync('sh', [shim], {
        encoding: 'utf-8',
        env: { ...process.env, HOME: home, PATH: `${pathBin}:/usr/bin:/bin` },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe('path');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('writes a Git Bash sh entry point alongside mindos.cmd', async () => {
    const { buildWindowsShShimScript } = await import('./cli-shim.js');
    const script = buildWindowsShShimScript('C:\\Users\\张三\\.mindos\\runtime\\bin\\cli.js', 'C:\\Users\\张三', desktop);

    expect(script.startsWith('#!/bin/sh')).toBe(true);
    expect(script).not.toContain('\r\n'); // LF only — CRLF breaks sh in Git Bash
    expect(script).toContain(`"$HOME"'/.mindos/runtime/bin/cli.js'`);
    expect(script).toContain('exec "$PATH_NODE" "$CLI" "$@"');
  });

  it('updates Windows PATH via raw registry values preserving REG_EXPAND_SZ entries', async () => {
    const { buildWindowsPathRegistryScript } = await import('./cli-shim.js');
    const script = buildWindowsPathRegistryScript();

    expect(script).toContain('DoNotExpandEnvironmentNames');
    expect(script).toContain('[Microsoft.Win32.RegistryValueKind]::ExpandString');
    expect(script).toContain('SendMessageTimeout'); // raw registry writes don't broadcast WM_SETTINGCHANGE
    expect(script).toContain(`'%USERPROFILE%\\.mindos\\bin'`);
    expect(script).not.toContain("GetEnvironmentVariable('Path', 'User')");
  });

  it('does not treat commented-out PATH mentions as an existing install', async () => {
    const { hasActiveMindosPathLine } = await import('./cli-shim.js');

    expect(hasActiveMindosPathLine('# export PATH="$HOME/.mindos/bin:$PATH"\n')).toBe(false);
    expect(hasActiveMindosPathLine('export PATH="$HOME/.mindos/bin:$PATH"\n')).toBe(true);
    expect(hasActiveMindosPathLine('')).toBe(false);
  });

  it('guards cwd conditionally in the unix shim instead of always cd-ing to $HOME', async () => {
    const { buildUnixShimScript } = await import('./cli-shim.js');
    for (const owner of ['cli', 'desktop'] as const) {
      const script = buildUnixShimScript('/x/cli.js', { owner });
      expect(script).toContain('if ! pwd >/dev/null 2>&1; then cd "$HOME"');
      expect(script).not.toContain('\ncd "$HOME" 2>/dev/null || true');
    }
  });

  it('passes sh -n for every POSIX script it generates', async () => {
    if (process.platform === 'win32') return;
    const { buildUnixShimScript, buildWindowsShShimScript } = await import('./cli-shim.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { spawnSync } = await import('node:child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindos-shim-syntax-'));
    try {
      for (const [name, content] of [
        ['unix-cli.sh', buildUnixShimScript('/x/cli.js', { owner: 'cli' })],
        ['unix-desktop.sh', buildUnixShimScript('/x/cli.js', { owner: 'desktop', downloadUrl: 'https://example.com' })],
        ['gitbash.sh', buildWindowsShShimScript('C:\\Users\\张三\\.mindos\\runtime\\bin\\cli.js', 'C:\\Users\\张三', desktop)],
      ] as const) {
        const file = path.join(dir, name);
        fs.writeFileSync(file, content, 'utf-8');
        const res = spawnSync('sh', ['-n', file], { encoding: 'utf-8' });
        expect(res.status, `${name} failed sh -n: ${res.stderr}`).toBe(0);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recognises either installer\'s rc marker, but not a commented-out PATH line', async () => {
    const { rcFileHasMindosPath } = await import('./cli-shim.js');
    expect(rcFileHasMindosPath('# MindOS CLI\nexport PATH="$HOME/.mindos/bin:$PATH"')).toBe(true);
    expect(rcFileHasMindosPath('# MindOS Desktop — CLI (mindos)\n')).toBe(true);
    expect(rcFileHasMindosPath('# export PATH="$HOME/.mindos/bin:$PATH"\n')).toBe(false);
  });
});
