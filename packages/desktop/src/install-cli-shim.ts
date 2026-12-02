/**
 * Install a `mindos` shell command that delegates to the bundled (or dev) CLI.
 * Does not use npm global install — writes ~/.mindos/bin/mindos and optionally
 * appends PATH to ~/.zshrc (etc.).
 */
import { app, dialog, BrowserWindow, Notification } from 'electron';
import path from 'path';
import { createHash } from 'crypto';
import { execFile } from 'child_process';
import {
  mkdirSync,
  writeFileSync,
  chmodSync,
  existsSync,
  readFileSync,
  appendFileSync,
  renameSync,
  unlinkSync,
} from 'fs';
import { getDefaultBundledMindOsDirectory } from './mindos-runtime-path';
import { resolveCliPath } from './mindos-runtime-layout';
import { getDesktopConfigDir, getDesktopHome } from './desktop-home';
import { MINDOS_DOWNLOAD_URL } from './public-urls';
import { getUiLang } from './i18n/lang';
import semver from 'semver';
import {
  buildFishPathBlock,
  buildShellRcPathBlock,
  buildUnixShimScript,
  buildWindowsCmdShimScript,
  buildWindowsPathRegistryScript,
  buildWindowsShShimScript,
  rcFileHasMindosPath,
  shellRcTargets,
  WINDOWS_SHIM_PATH_ENTRY,
} from '@geminilight/mindos/cli-shim';

const SHELL_MARKER = '# MindOS Desktop — CLI (mindos)';

function shimDir(): string {
  return path.join(getDesktopConfigDir(), 'bin');
}

function shimPath(): string {
  return path.join(shimDir(), process.platform === 'win32' ? 'mindos.cmd' : 'mindos');
}

/** Git Bash / MSYS entry point on Windows — bash ignores PATHEXT, so `mindos` needs a real sh script. */
function shShimPath(): string {
  return path.join(shimDir(), 'mindos');
}

/**
 * Resolve the best CLI entry point: prefer cached runtime (Core Hot Update)
 * over bundled if it has a newer version.
 */
function resolveCliJs(): string | null {
  const bundledRoot = getDefaultBundledMindOsDirectory();
  let bundledCli: string | null = null;
  let bundledVersion: string | null = null;
  if (bundledRoot) {
    const p = resolveCliPath(bundledRoot);
    if (existsSync(p)) {
      bundledCli = p;
      try {
        const pkg = JSON.parse(readFileSync(path.join(bundledRoot, 'package.json'), 'utf-8'));
        bundledVersion = typeof pkg.version === 'string' ? pkg.version : null;
      } catch { /* ignore */ }
    }
  }

  // Check cached runtime (installed by Core Hot Update)
  const cachedRoot = path.join(getDesktopConfigDir(), 'runtime');
  const cachedCli = path.join(cachedRoot, 'bin', 'cli.js');
  if (existsSync(cachedCli)) {
    let cachedVersion: string | null = null;
    try {
      const pkg = JSON.parse(readFileSync(path.join(cachedRoot, 'package.json'), 'utf-8'));
      cachedVersion = typeof pkg.version === 'string' ? pkg.version : null;
    } catch { /* ignore */ }

    // Prefer cached if it has a newer version than bundled
    if (cachedVersion && semver.valid(cachedVersion)) {
      if (!bundledVersion || !semver.valid(bundledVersion) || semver.gt(cachedVersion, bundledVersion)) {
        return cachedCli;
      }
    }
  }

  if (bundledCli) return bundledCli;

  if (!app.isPackaged) {
    const devRoot = path.resolve(app.getAppPath(), '..');
    const dev = resolveCliPath(devRoot);
    return existsSync(dev) ? dev : null;
  }
  return null;
}

/** Generate the platform's shim script(s). Index 0 is always `shimPath()`; on Windows index 1 is the Git Bash entry point. */
function buildShimScripts(cliJs: string): string[] {
  if (process.platform === 'win32') {
    const home = getDesktopHome();
    return [
      buildWindowsCmdShimScript(cliJs, home, { owner: 'desktop' }),
      buildWindowsShShimScript(cliJs, home, { owner: 'desktop' }),
    ];
  }
  return [buildUnixShimScript(cliJs, { owner: 'desktop', downloadUrl: MINDOS_DOWNLOAD_URL })];
}

function writeShimScripts(scripts: string[]): void {
  mkdirSync(shimDir(), { recursive: true });
  writeFileSync(shimPath(), scripts[0], 'utf-8');
  if (process.platform === 'win32') {
    // LF on purpose — sh scripts with CRLF break in Git Bash
    writeFileSync(shShimPath(), scripts[1], 'utf-8');
    try { chmodSync(shShimPath(), 0o755); } catch { /* NTFS — Git Bash runs it via shebang regardless */ }
    return;
  }
  try { chmodSync(shimPath(), 0o755); } catch { /* ignore */ }
}

/**
 * Install stamp — records what the last successful install produced so
 * steady-state launches can skip every write AND the Windows PowerShell PATH
 * step (which costs 0.5-3s per launch). The stamp invalidates whenever the
 * resolved CLI target, the generated script content, or the PATH-append
 * setting changes; the on-disk shim content is also verified so a deleted or
 * tampered shim self-heals on the next launch.
 */
const CLI_SHIM_STAMP_VERSION = 1;

function cliShimStampPath(): string {
  return path.join(getDesktopConfigDir(), 'cli-shim-stamp.json');
}

function buildCliShimStamp(cliJs: string, appendPath: boolean, scripts: string[]): string {
  const hash = createHash('sha256').update(scripts.join('\u0000')).digest('hex');
  return JSON.stringify({ v: CLI_SHIM_STAMP_VERSION, cliJs, appendPath, hash });
}

function readFileOrNull(p: string): string | null {
  try {
    return readFileSync(p, 'utf-8');
  } catch {
    return null;
  }
}

function isCliShimUpToDate(stamp: string, scripts: string[]): boolean {
  if (readFileOrNull(cliShimStampPath()) !== stamp) return false;
  if (readFileOrNull(shimPath()) !== scripts[0]) return false;
  if (process.platform === 'win32' && readFileOrNull(shShimPath()) !== scripts[1]) return false;
  return true;
}

/**
 * Append ~/.mindos/bin to user PATH on Windows via the raw registry API.
 * Async on purpose — the synchronous variant blocked the Electron main process
 * for 0.5-3s before the first frame could paint. Returns true if PATH was modified.
 */
export async function appendMindosBinToWindowsPath(): Promise<boolean> {
  try {
    // -EncodedCommand sidesteps every cmd/PowerShell quoting pitfall
    const encoded = Buffer.from(buildWindowsPathRegistryScript(), 'utf16le').toString('base64');
    const out = await new Promise<string>((resolveExec, rejectExec) => {
      execFile('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded,
      ], { encoding: 'utf-8', timeout: 10000, windowsHide: true }, (err, stdout) => {
        if (err) rejectExec(err);
        else resolveExec(String(stdout));
      });
    });
    const changed = out.includes('CHANGED');
    if (changed) console.info(`[MindOS] Added ${WINDOWS_SHIM_PATH_ENTRY} to Windows user PATH`);
    return changed;
  } catch (err) {
    console.warn('[MindOS] Could not update Windows PATH:', err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * Append ~/.mindos/bin to PATH in ALL relevant shell rc files (idempotent per file).
 *
 * AI Agents (Claude Code, Cursor, etc.) run commands via non-interactive shells:
 * - Non-interactive zsh reads ~/.zshenv (NOT ~/.zshrc)
 * - Non-interactive bash reads ~/.bashrc (some systems) or nothing
 * - Fish reads ~/.config/fish/conf.d/*.fish always
 *
 * We must write to ALL relevant files so the PATH is available everywhere.
 * Returns true if we appended to at least one file.
 */
async function appendMindosBinToShellRc(): Promise<boolean> {
  if (process.platform === 'win32') return appendMindosBinToWindowsPath();
  const home = getDesktopHome();
  let appended = false;

  for (const { name, mustCreate } of shellRcTargets(process.platform)) {
    const full = path.join(home, name);
    const fileExists = existsSync(full);
    if (!fileExists && !mustCreate) continue;
    // Either installer's marker, or an uncommented PATH line, means it is done.
    if (fileExists) {
      try {
        if (rcFileHasMindosPath(readFileSync(full, 'utf-8'))) continue;
      } catch { continue; }
    }
    try {
      appendFileSync(full, buildShellRcPathBlock(SHELL_MARKER), 'utf-8');
      appended = true;
    } catch {
      // Best effort — don't fail the whole install for one file
    }
  }

  // Fish shell support: write fish-syntax config if fish config dir exists
  try {
    const fishConfD = path.join(home, '.config', 'fish', 'conf.d');
    if (existsSync(fishConfD)) {
      const fishFile = path.join(fishConfD, 'mindos.fish');
      if (!existsSync(fishFile) || !rcFileHasMindosPath(readFileSync(fishFile, 'utf-8'))) {
        writeFileSync(fishFile, buildFishPathBlock(SHELL_MARKER), 'utf-8');
        appended = true;
      }
    }
  } catch { /* best effort */ }

  return appended;
}

export function buildWindowsUninstallScript(): string {
  return [
    '@echo off',
    'rem MindOS upgrade-safe cleanup v2',
    'if /I not "%~1"=="--purge" exit /b 0',
    'setlocal',
    'echo MindOS Cleanup',
    'echo.',
    'set "MINDOS_DIR=%USERPROFILE%\\.mindos"',
    '',
    'rem 1. Kill running MindOS processes',
    'for %%F in ("%MINDOS_DIR%\\mindos.pid" "%MINDOS_DIR%\\desktop-children.pid" "%MINDOS_DIR%\\ssh-tunnel.pid") do (',
    '  if exist "%%~F" (',
    '    for /f "usebackq delims=" %%P in ("%%~F") do (',
    '      for /f "usebackq delims=" %%C in (`powershell.exe -NoProfile -NonInteractive -Command "$p = Get-CimInstance Win32_Process -Filter \'ProcessId = %%P\' -ErrorAction SilentlyContinue; if ($p) { $p.CommandLine }" 2^>nul`) do (',
    '        echo %%C | findstr /I /C:"\\.mindos\\runtime\\" /C:"mindos-runtime" /C:"@geminilight\\mindos" /C:"\\packages\\web\\.next\\standalone\\server.js" /C:"\\dist\\protocols\\mcp-server\\index.cjs" >nul && taskkill /PID %%P /T /F >nul 2>nul',
    '      )',
    '    )',
    '    del /f /q "%%~F" >nul 2>nul',
    '  )',
    ')',
    '',
    'rem 2. Remove Desktop-managed runtimes and CLI shim. Knowledge base is NOT touched.',
    'for %%D in ("%MINDOS_DIR%\\node" "%MINDOS_DIR%\\runtime" "%MINDOS_DIR%\\runtime-downloading" "%MINDOS_DIR%\\runtime-old") do (',
    '  if exist "%%~D" rmdir /s /q "%%~D"',
    ')',
    'del /f /q "%MINDOS_DIR%\\runtime-download.tar.gz" >nul 2>nul',
    'if exist "%MINDOS_DIR%\\bin\\mindos.cmd" del /f /q "%MINDOS_DIR%\\bin\\mindos.cmd"',
    'if exist "%MINDOS_DIR%\\bin\\mindos" del /f /q "%MINDOS_DIR%\\bin\\mindos"',
    'if exist "%MINDOS_DIR%\\bin" rmdir "%MINDOS_DIR%\\bin" >nul 2>nul',
    '',
    'rem 3. Remove MindOS bin from the user PATH (raw registry read/write so',
    'rem    REG_EXPAND_SZ entries like %%JAVA_HOME%%\\bin are not flattened)',
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true); if ($key) { $cur = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); $binNorm = (Join-Path $env:USERPROFILE '.mindos\\bin').TrimEnd('\\').ToLowerInvariant(); $parts = $cur -split ';' | Where-Object { $_ -and ([Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\').ToLowerInvariant()) -ne $binNorm }; $key.SetValue('Path', ($parts -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString) }" >nul 2>nul`,
    '',
    'rem 4. Remove Desktop config and state files. Knowledge base is NOT touched.',
    'del /f /q "%MINDOS_DIR%\\config.json" >nul 2>nul',
    'del /f /q "%MINDOS_DIR%\\stdin-watchdog.cjs" >nul 2>nul',
    'del /f /q "%MINDOS_DIR%\\desktop-cli-path-notify-v1" >nul 2>nul',
    'del /f /q "%MINDOS_DIR%\\update-status.json" >nul 2>nul',
    'del /f /q "%MINDOS_DIR%\\cli-shim-stamp.json" >nul 2>nul',
    'if exist "%MINDOS_DIR%\\tmp" rmdir /s /q "%MINDOS_DIR%\\tmp"',
    'if exist "%MINDOS_DIR%\\sessions" rmdir /s /q "%MINDOS_DIR%\\sessions"',
    'if exist "%APPDATA%\\MindOS" rmdir /s /q "%APPDATA%\\MindOS"',
    'if exist "%LOCALAPPDATA%\\MindOS" rmdir /s /q "%LOCALAPPDATA%\\MindOS"',
    'if exist "%LOCALAPPDATA%\\com.geminilight.mindos" rmdir /s /q "%LOCALAPPDATA%\\com.geminilight.mindos"',
    '',
    'echo.',
    'echo Done. Your knowledge base was NOT touched.',
    'echo To also remove it: delete %USERPROFILE%\\MindOS\\mind',
    '',
    'rem 5. Self-remove — must be the LAST line: cmd reads batch files from disk',
    'rem line by line, so anything after a plain `del "%~f0"` never executes.',
    'rem The (goto) trick ends parsing while the rest of THIS line still runs.',
    '(goto) 2>nul & del /f /q "%~f0" >nul 2>nul & rmdir "%MINDOS_DIR%" >nul 2>nul',
    '',
  ].join('\r\n');
}

export function buildUnixUninstallScript(): string {
  return `#!/bin/sh
# MindOS Cleanup Script
# Generated by MindOS Desktop — cleans up residual files after app deletion.
# Your knowledge base (~/MindOS/mind) is NOT touched.

set -e
echo "MindOS Cleanup"
echo ""

is_mindos_cmd() {
  case "$1" in
    */.mindos/runtime/*|*mindos-runtime*|*node_modules/@geminilight/mindos/*|*@geminilight/mindos/*|*/packages/web/.next/standalone/server.js*|*/dist/protocols/mcp-server/index.cjs*)
      return 0
      ;;
  esac
  return 1
}

is_ssh_cmd() {
  comm="$1"
  case "$(basename "$comm")" in
    ssh|ssh.exe)
      return 0
      ;;
  esac
  return 1
}

terminate_pid() {
  pid="$1"
  label="$2"
  kill "$pid" 2>/dev/null && echo "  Stopped $label process $pid" || true
  i=0
  while [ "$i" -lt 10 ]; do
    if ! kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
    sleep 0.1
    i=$((i + 1))
  done
  kill -KILL "$pid" 2>/dev/null || true
}

# 1. Kill running MindOS processes
for pid_file in "$HOME/.mindos/mindos.pid" "$HOME/.mindos/desktop-children.pid"; do
  if [ -f "$pid_file" ]; then
    while IFS= read -r pid; do
      cmd="$(ps -p "$pid" -o args= 2>/dev/null || true)"
      if is_mindos_cmd "$cmd"; then
        terminate_pid "$pid" "MindOS"
      fi
    done < "$pid_file"
    rm -f "$pid_file"
  fi
done

# 1b. Kill orphaned SSH tunnel if it is still owned by ssh.
pid_file="$HOME/.mindos/ssh-tunnel.pid"
if [ -f "$pid_file" ]; then
  while IFS= read -r pid; do
    comm="$(ps -p "$pid" -o comm= 2>/dev/null || true)"
    if is_ssh_cmd "$comm"; then
      terminate_pid "$pid" "SSH tunnel"
    fi
  done < "$pid_file"
  rm -f "$pid_file"
fi

# 2. Remove Desktop-managed runtimes and caches. Knowledge base is NOT touched.
for managed in "$HOME/.mindos/node" "$HOME/.mindos/runtime" "$HOME/.mindos/runtime-downloading" "$HOME/.mindos/runtime-old"; do
  if [ -e "$managed" ]; then
    echo "  Removing $managed..."
    rm -rf "$managed"
  fi
done
rm -f "$HOME/.mindos/runtime-download.tar.gz"

# 3. Remove CLI shim
rm -f "$HOME/.mindos/bin/mindos"
rmdir "$HOME/.mindos/bin" 2>/dev/null || true

# 4. Clean PATH injection from shell rc files
for rc in "$HOME/.zshenv" "$HOME/.zshrc" "$HOME/.zprofile" "$HOME/.bash_profile" "$HOME/.bashrc" "$HOME/.profile"; do
  if [ -f "$rc" ] && grep -Eq '# MindOS Desktop|# MindOS CLI|export PATH="\\$HOME/\\.mindos/bin:\\$PATH"' "$rc"; then
    # Remove current Desktop marker blocks, legacy CLI marker blocks, and exact raw PATH lines.
    if [ "$(uname)" = "Darwin" ]; then
      sed -i '' -e '/# MindOS Desktop/,+1d' -e '/# MindOS CLI/,+1d' -e '\\#export PATH="\\$HOME/\\.mindos/bin:\\$PATH"#d' "$rc"
    else
      sed -i -e '/# MindOS Desktop/,+1d' -e '/# MindOS CLI/,+1d' -e '\\#export PATH="\\$HOME/\\.mindos/bin:\\$PATH"#d' "$rc"
    fi
    echo "  Cleaned $rc"
  fi
done
# Clean fish config
if [ -f "$HOME/.config/fish/conf.d/mindos.fish" ]; then
  rm -f "$HOME/.config/fish/conf.d/mindos.fish"
  echo "  Cleaned fish config"
fi

# 5. Note MCP client configs that still reference MindOS
for cfg in "$HOME/.claude.json" "$HOME/.cursor/mcp.json" "$HOME/.codeium/windsurf/mcp_config.json"; do
  if [ -f "$cfg" ] && grep -q "mindos" "$cfg"; then
    echo "  Note: $cfg still references MindOS — remove the 'mindos' entry manually."
  fi
done

# 6. Remove config and state files
rm -f "$HOME/.mindos/config.json"
rm -f "$HOME/.mindos/stdin-watchdog.cjs"
rm -f "$HOME/.mindos/desktop-cli-path-notify-v1"
rm -f "$HOME/.mindos/update-status.json"
rm -f "$HOME/.mindos/cli-shim-stamp.json"
rm -rf "$HOME/.mindos/tmp"
rm -rf "$HOME/.mindos/sessions"

# 7. Remove Electron app data (macOS)
if [ "$(uname)" = "Darwin" ]; then
  rm -rf "$HOME/Library/Application Support/MindOS"
  rm -rf "$HOME/Library/Caches/com.geminilight.mindos"
  rm -f "$HOME/Library/Preferences/com.geminilight.mindos.plist"
fi

# 8. Self-remove
rm -f "$HOME/.mindos/uninstall.sh"
rmdir "$HOME/.mindos" 2>/dev/null || true

echo ""
echo "Done. Your knowledge base was NOT touched."
echo "To also remove it: rm -rf ~/MindOS/mind"
`;
}

/** Generate ~/.mindos/uninstall.sh/.bat for cleanup after app deletion */
function writeUninstallScript(): void {
  const isWin = process.platform === 'win32';
  const scriptPath = path.join(getDesktopHome(), '.mindos', isWin ? 'uninstall.bat' : 'uninstall.sh');
  const content = isWin ? buildWindowsUninstallScript() : buildUnixUninstallScript();
  const existing = existsSync(scriptPath) ? readFileSync(scriptPath) : null;
  if (existing?.equals(Buffer.from(content))) return;
  mkdirSync(path.dirname(scriptPath), { recursive: true });
  // Preserve custom and old generated scripts before migration. Hash naming
  // makes retries idempotent, and failure to back up must stop replacement.
  if (existing !== null) {
    const hash = createHash('sha256').update(existing).digest('hex').slice(0, 16);
    const backup = `${scriptPath}.backup-${hash}`;
    if (!existsSync(backup)) writeFileSync(backup, existing, { flag: 'wx', mode: 0o600 });
  }
  const temp = `${scriptPath}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, content, { mode: 0o755 });
    renameSync(temp, scriptPath);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

const NOTIFY_FLAG = 'desktop-cli-path-notify-v1';

function notifyFlagPath(): string {
  return path.join(getDesktopConfigDir(), NOTIFY_FLAG);
}

function showMessageBoxSafe(
  parent: BrowserWindow | null | undefined,
  options: Electron.MessageBoxOptions,
): void {
  const win = parent && !parent.isDestroyed() ? parent : null;
  if (win) void dialog.showMessageBox(win, options);
  else void dialog.showMessageBox(options);
}

/** One-time hint after ~/.mindos/bin is appended to shell rc — banner, not a blocking dialog. */
function notifyPathAppendedOnce(): void {
  if (existsSync(notifyFlagPath())) return;
  try {
    writeFileSync(notifyFlagPath(), new Date().toISOString(), 'utf-8');
  } catch {
    /* still try notification */
  }

  const zh = getUiLang() === 'zh';
  const title = zh ? 'mindos 命令行已就绪' : 'mindos CLI is ready';
  // Say which files were touched and how to undo it — this edits the user's
  // shell startup files without a prompt, so the notice must be specific.
  const body = zh
    ? '已写入 ~/.mindos/bin 并在 shell 配置中加入 PATH。新开终端后运行 mindos --help；卸载 MindOS 会自动移除这些改动。'
    : '~/.mindos/bin was created and added to PATH in your shell startup files. Open a new terminal, then run mindos --help. Uninstalling MindOS removes these changes.';

  if (Notification.isSupported()) {
    try {
      new Notification({ title, body }).show();
      return;
    } catch {
      /* fall through */
    }
  }
  console.info(`[MindOS] ${title} — ${body}`);
}

/**
 * Sync shim on disk so the CLI tracks the current .app location, then write
 * the install stamp. Steady-state launches (stamp + on-disk shim both match)
 * skip everything — including the Windows PowerShell PATH step — so calling
 * this on every launch costs two small file reads.
 * Optionally append PATH once; first PATH change triggers a one-time OS notification (no modal).
 */
export async function ensureMindosCliShim(opts?: {
  /** default true on macOS/Linux */
  appendPath?: boolean;
  /** rewrite + re-run PATH setup even when the stamp matches (tray refresh, core update) */
  force?: boolean;
}): Promise<{ ok: boolean; error?: string; pathAppended?: boolean; skipped?: boolean }> {
  const cliJs = resolveCliJs();
  if (!cliJs) {
    const msg =
      'Bundled MindOS CLI not found (mindos-runtime/bin/cli.js). Reinstall the app or run from a built repo.';
    console.error('[MindOS]', msg);
    return { ok: false, error: msg };
  }

  const doAppend = opts?.appendPath !== false;

  let scripts: string[];
  try {
    scripts = buildShimScripts(cliJs);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[MindOS] Failed to build CLI shim:', msg);
    return { ok: false, error: msg };
  }
  const stamp = buildCliShimStamp(cliJs, doAppend, scripts);

  try {
    writeUninstallScript();
  } catch (error) {
    return { ok: false, error: `Could not safely update the cleanup script: ${error instanceof Error ? error.message : String(error)}` };
  }

  if (!opts?.force && isCliShimUpToDate(stamp, scripts)) {
    return { ok: true, pathAppended: false, skipped: true };
  }

  try {
    writeShimScripts(scripts);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[MindOS] Failed to write CLI shim:', msg);
    return { ok: false, error: msg };
  }

  let appended = false;
  if (doAppend) {
    try {
      appended = await appendMindosBinToShellRc();
    } catch (e) {
      console.warn('[MindOS] Could not append PATH to shell rc:', e);
    }
  }

  if (appended) notifyPathAppendedOnce();

  try {
    writeFileSync(cliShimStampPath(), stamp, 'utf-8');
  } catch {
    /* stamp is a perf guard only — failing to write it must not fail the install */
  }

  console.info('[MindOS] CLI shim:', shimPath(), '→', cliJs);
  return { ok: true, pathAppended: appended };
}

/** Minimal window surface the deferral helper needs (BrowserWindow-compatible). */
export interface ShimDeferrableWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  once(event: 'show', listener: () => void): unknown;
}

/**
 * Run the shim install only after the given window (the boot shell) has painted.
 * Installing before first paint white-screened every Windows launch because
 * the PATH step shells out to PowerShell. A fallback timer guarantees the
 * install still happens if the window never fires 'show' (e.g. closed early).
 */
export function scheduleCliShimInstall(
  win: ShimDeferrableWindow | null,
  install: () => void,
  schedule: (fn: () => void, delayMs: number) => unknown = (fn, ms) => setTimeout(fn, ms),
  fallbackDelayMs = 3000,
): 'after-show' | 'deferred' {
  let ran = false;
  const runOnce = () => {
    if (ran) return;
    ran = true;
    install();
  };
  if (win && !win.isDestroyed() && !win.isVisible()) {
    win.once('show', () => schedule(runOnce, 0));
    schedule(runOnce, fallbackDelayMs);
    return 'after-show';
  }
  schedule(runOnce, 0);
  return 'deferred';
}

export function buildRefreshCliSuccessDialog(
  platform: NodeJS.Platform,
  zh: boolean,
  pathAppended: boolean,
): Electron.MessageBoxOptions {
  if (platform === 'win32') {
    return {
      type: 'info',
      title: zh ? 'mindos 命令' : 'mindos command',
      message: pathAppended
        ? (zh
            ? `已更新 ${shimPath()}，并已将 ${shimDir()} 加入用户 PATH。请新开终端后运行 mindos --help。`
            : `Updated ${shimPath()} and added ${shimDir()} to your user PATH. Open a new terminal, then run mindos --help.`)
        : (zh
            ? `已更新 ${shimPath()}。如果新终端仍找不到 mindos，请将以下目录加入用户 PATH：`
            : `Updated ${shimPath()}. If a new terminal still cannot find mindos, add this folder to your user PATH:`),
      detail: shimDir(),
    };
  }

  return {
    type: 'info',
    title: zh ? 'mindos 命令' : 'mindos command',
    message: zh
      ? '已更新 ~/.mindos/bin/mindos。若终端仍提示找不到命令，请新开终端窗口，或执行 source ~/.zshrc。'
      : 'Updated ~/.mindos/bin/mindos. Open a new terminal or run source ~/.zshrc if the command is not found.',
    detail: shimPath(),
  };
}

/** Tray / manual: refresh shim + show result (and Windows PATH hint). Forced — bypasses the install stamp. */
export async function refreshMindosCliAndNotify(parent: BrowserWindow | null): Promise<void> {
  const r = await ensureMindosCliShim({ appendPath: true, force: true });
  const zh = getUiLang() === 'zh';
  if (r.ok) {
    showMessageBoxSafe(parent, buildRefreshCliSuccessDialog(process.platform, zh, r.pathAppended === true));
    return;
  }
  showMessageBoxSafe(parent, {
    type: 'error',
    title: zh ? 'mindos 安装失败' : 'mindos install failed',
    message: r.error ?? 'Unknown error',
  });
}
