import { describe, expect, it } from 'vitest';
import { assertDestructiveFileOperationAllowed, isBuiltinAssistantPath } from './protected-paths.js';

describe('protected knowledge paths', () => {
  it('recognizes built-in Assistants in file and directory form, however the path is spelled', () => {
    for (const p of [
      '.mindos/assistants/dreaming.md',
      './.mindos/assistants/dreaming.md',
      '/.mindos/assistants/dreaming/',
      '.mindos\\assistants\\dreaming\\prompt.md',
      '.mindos/assistants/x/../dreaming.md',
    ]) expect(isBuiltinAssistantPath(p), p).toBe(true);
  });

  it('leaves custom Assistants and look-alike paths alone', () => {
    for (const p of ['.mindos/assistants/my-helper.md', 'notes/.mindos/assistants/dreaming.md', '.mindos/assistants', '']) {
      expect(isBuiltinAssistantPath(p), p).toBe(false);
    }
  });

  it('protects TODO.md from deletion only, at the root only', () => {
    expect(() => assertDestructiveFileOperationAllowed('./TODO.md', 'deleted')).toThrow(/protected/);
    expect(() => assertDestructiveFileOperationAllowed('TODO.md', 'renamed')).not.toThrow();
    expect(() => assertDestructiveFileOperationAllowed('Projects/TODO.md', 'deleted')).not.toThrow();
  });

  it('reports a 403 so HTTP hosts map it to Forbidden', () => {
    try {
      assertDestructiveFileOperationAllowed('.mindos/assistants/echo-insight.md', 'moved');
      expect.unreachable();
    } catch (error) {
      expect((error as { statusCode?: number }).statusCode).toBe(403);
      expect((error as Error).message).toContain('built-in Assistant');
    }
  });
});
