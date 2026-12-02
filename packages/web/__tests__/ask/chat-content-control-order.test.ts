import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(__dirname, '../../../..');

// The react-hooks/refs check for this file lives in __tests__/react-hooks-refs-lint.test.ts.
describe('ChatContent control order', () => {
  it('renders ACP agent mode before permission and ACP model controls after permission', { timeout: 60_000 }, () => {
    const source = readFileSync(resolve(repoRoot, 'packages/web/components/chat/ChatContent.tsx'), 'utf-8');
    const agentModeIndex = source.indexOf('<AcpRuntimeOptionsCapsule');
    const permissionIndex = source.indexOf('<ModeCapsule');
    const modelEffortIndex = source.indexOf('<AcpRuntimeOptionsCapsule', agentModeIndex + 1);

    expect(agentModeIndex).toBeGreaterThan(-1);
    expect(permissionIndex).toBeGreaterThan(-1);
    expect(modelEffortIndex).toBeGreaterThan(-1);
    expect(agentModeIndex).toBeLessThan(permissionIndex);
    expect(permissionIndex).toBeLessThan(modelEffortIndex);
    expect(source.slice(agentModeIndex, permissionIndex)).toContain("controlKeys={['mode']}");
    expect(source.slice(modelEffortIndex, modelEffortIndex + 400)).toContain("controlKeys={['model', 'thoughtLevel']}");
  });
});
