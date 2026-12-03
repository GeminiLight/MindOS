/**
 * Vitest setup shared by every suite: each test worker gets its own temporary
 * HOME, so code that defaults MindOS state to `os.homedir()/.mindos` (config,
 * embedding index, private records, sync locks …) can never write into the
 * developer's real home, which on this project is also their live MindOS.
 *
 * Production code is unchanged; only the test process sees the temp home.
 * A test that truly needs the real home can read MINDOS_TEST_REAL_HOME.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const KEY = '__mindosIsolatedHome';
if (!globalThis[KEY]) {
  const realHome = process.env.HOME || process.env.USERPROFILE || '';
  const home = mkdtempSync(join(tmpdir(), 'mindos-test-home-'));
  globalThis[KEY] = home;
  process.env.MINDOS_TEST_REAL_HOME = realHome;
  // Tool caches stay where they are: they are not MindOS state, and a test
  // that spawns pnpm (through corepack) or npm needs them to start at all.
  if (realHome) {
    const corepack = process.env.COREPACK_HOME || join(realHome, '.cache', 'node', 'corepack');
    process.env.COREPACK_HOME = corepack;
    process.env.npm_config_cache ||= join(realHome, '.npm');
    // Some pnpm shims hard-code `$HOME/.cache/node/corepack`; link it into the temp home.
    if (existsSync(corepack)) {
      try {
        mkdirSync(join(home, '.cache', 'node'), { recursive: true });
        symlinkSync(corepack, join(home, '.cache', 'node', 'corepack'), 'dir');
      } catch { /* the env var above still covers standard corepack */ }
    }
  }
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  // A fresh HOME has no git identity; tests that commit would fail without one.
  process.env.GIT_AUTHOR_NAME ||= 'MindOS Test';
  process.env.GIT_AUTHOR_EMAIL ||= 'test@mindos.invalid';
  process.env.GIT_COMMITTER_NAME ||= 'MindOS Test';
  process.env.GIT_COMMITTER_EMAIL ||= 'test@mindos.invalid';
  process.once('exit', () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ } });
}
