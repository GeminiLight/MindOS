import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'path';

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => path.join(process.cwd(), 'tmp-install-cli-shim-home'),
    isPackaged: false,
  },
  BrowserWindow: class {},
  Notification: class {},
  dialog: {},
}));

describe('install-cli-shim', () => {
  beforeEach(() => {
    vi.stubEnv('MINDOS_DESKTOP_HOME_DIR', path.join(process.cwd(), 'tmp-install-cli-shim-home'));
  });
  afterEach(() => { vi.unstubAllEnvs(); });
  it('generates sh scripts that pass sh -n syntax checking', async () => {
    if (process.platform === 'win32') return;
    const { buildUnixUninstallScript } = await import('./install-cli-shim');
    const { spawnSync } = await import('child_process');
    const fs = await import('fs');
    const os = await import('os');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindos-shim-syntax-'));
    try {
      for (const [name, content] of [
        ['uninstall.sh', buildUnixUninstallScript()],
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

  it('generates a Windows cleanup script without touching the knowledge base', async () => {
    const { buildWindowsUninstallScript } = await import('./install-cli-shim');

    const script = buildWindowsUninstallScript();

    expect(script).toContain('taskkill /PID');
    expect(script).toContain('mindos.cmd');
    expect(script).toContain('%MINDOS_DIR%\\runtime');
    expect(script).toContain('%MINDOS_DIR%\\runtime-downloading');
    expect(script).toContain('%MINDOS_DIR%\\runtime-old');
    expect(script).toContain('%MINDOS_DIR%\\runtime-download.tar.gz');
    expect(script).toContain('DoNotExpandEnvironmentNames');
    expect(script).toContain('[Environment]::ExpandEnvironmentVariables');
    expect(script).toContain('[Microsoft.Win32.RegistryValueKind]::ExpandString');
    expect(script).toContain('%~f0');
    // Self-delete must be the LAST command line — cmd reads batch files from
    // disk line by line, so trailing commands after a plain del never run
    const lines = script.split('\r\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('rem'));
    expect(lines[lines.length - 1]).toContain('(goto) 2>nul');
    expect(lines[lines.length - 1]).toContain('%~f0');
    expect(script).not.toContain('rmdir /s /q "%USERPROFILE%\\MindOS\\mind"');
    expect(script).not.toContain('del /f /q "%USERPROFILE%\\MindOS\\mind"');
    expect(script).not.toContain('TODO: uninstall.bat');
  });

  it('verifies Windows PID command lines before killing uninstall leftovers', async () => {
    const { buildWindowsUninstallScript } = await import('./install-cli-shim');

    const script = buildWindowsUninstallScript();

    expect(script).toContain('Get-CimInstance Win32_Process');
    expect(script).toContain('CommandLine');
    expect(script).toContain('@geminilight\\mindos');
    expect(script).not.toContain('do taskkill /PID %%P /T /F');
  });

  it('verifies Unix PID command lines before killing uninstall leftovers', async () => {
    const { buildUnixUninstallScript } = await import('./install-cli-shim');

    const script = buildUnixUninstallScript();

    expect(script).toContain('ps -p "$pid" -o args=');
    expect(script).toContain('ps -p "$pid" -o comm=');
    expect(script).toContain('is_mindos_cmd()');
    expect(script).toContain('is_ssh_cmd()');
    expect(script).toContain('"$HOME/.mindos/ssh-tunnel.pid"');
    expect(script).toContain('*/.mindos/runtime/*');
    expect(script).toContain('"$HOME/.mindos/runtime"');
    expect(script).toContain('"$HOME/.mindos/runtime-downloading"');
    expect(script).toContain('"$HOME/.mindos/runtime-old"');
    expect(script).toContain('"$HOME/.mindos/runtime-download.tar.gz"');
    expect(script).toContain('/# MindOS CLI/,+1d');
    expect(script).not.toContain('while IFS= read -r pid; do\n      kill "$pid"');
    expect(script).not.toContain('rm -rf "$HOME/MindOS/mind"');
  });

  it('does not tell Windows users to manually add PATH after PATH was appended', async () => {
    const { buildRefreshCliSuccessDialog } = await import('./install-cli-shim');

    const dialog = buildRefreshCliSuccessDialog('win32', false, true);

    expect(dialog.message).toContain('added');
    expect(dialog.message).toContain('user PATH');
    expect(dialog.message).toContain('Open a new terminal');
    expect(dialog.message).not.toContain('add this folder');
  });
});
