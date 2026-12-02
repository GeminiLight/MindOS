import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Ratchet for `react-hooks/refs` (reading a ref during render). The rule is a
 * warning project-wide, and lint does not run in pre-push or CI, so this test
 * is what keeps the files already cleaned up from regressing. Add a file here
 * once it is clean. One ESLint run covers all of them: each run costs ~10 s
 * of startup, which four separate tests paid four times.
 */
const CLEAN_FILES = [
  'components/chat/ChatContent.tsx',
  'components/ask/ProviderModelCapsule.tsx',
  'components/Editor.tsx',
  'components/ShellLayout.tsx',
  'components/WysiwygEditor.tsx',
  'components/echo/EchoSegmentPageClient.tsx',
  'components/panels/SyncPopover.tsx',
  'hooks/useAiOrganize.ts',
  'hooks/useAgentChat.ts',
  'hooks/useAskPanel.ts',
  'hooks/useFileUpload.ts',
];

const repoRoot = resolve(__dirname, '../../..');

describe('react-hooks/refs ratchet', () => {
  it('keeps the cleaned-up components and hooks free of ref reads during render', { timeout: 60_000 }, () => {
    const result = spawnSync('pnpm', ['--filter', '@mindos/web', 'exec', 'eslint', '-f', 'json', ...CLEAN_FILES], {
      cwd: repoRoot,
      encoding: 'utf-8',
    });
    expect(result.status, result.stderr).toBe(0);

    const reports = JSON.parse(result.stdout) as Array<{
      filePath: string;
      messages: Array<{ ruleId: string | null; message: string; line: number }>;
    }>;
    expect(reports).toHaveLength(CLEAN_FILES.length);
    const refWarnings = reports.flatMap((report) => report.messages
      .filter((message) => message.ruleId === 'react-hooks/refs')
      .map((message) => `${report.filePath.replace(/^.*packages\/web\//, '')}:${message.line} ${message.message}`));
    expect(refWarnings).toEqual([]);
  });
});
