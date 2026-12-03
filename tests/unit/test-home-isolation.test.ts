import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

it('runs with a temporary HOME, so nothing can write to the real ~/.mindos', () => {
  const real = process.env.MINDOS_TEST_REAL_HOME;
  expect(real).toBeTruthy();
  expect(os.homedir()).not.toBe(real);
  expect(path.basename(os.homedir())).toMatch(/^mindos-test-home-/);
});
