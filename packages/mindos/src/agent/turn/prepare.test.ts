import { describe, expect, it } from 'vitest';
import {
  composeMindosTurnPrompt,
  describeMindosAttachmentLimitError,
  findOversizedUploadedFiles,
  resolveMindosTurnMode,
} from './prepare.js';
import { MINDOS_AGENT_ATTACHMENT_MAX_CHARS } from './attachment-limits.js';

describe('resolving the turn mode', () => {
  it('runs Plan read-only whatever level was requested', () => {
    const mode = resolveMindosTurnMode({ requestedMode: 'plan', requestedPermissionMode: 'full', prompt: 'refactor' });
    expect(mode).toMatchObject({ agentMode: 'plan', requestedPermissionMode: 'full', effectivePermissionMode: 'read' });
    expect(mode.permissionPolicy.permissionMode).toBe('read');
  });

  it('switches mode on a leading /goal and strips the command from the prompt', () => {
    const mode = resolveMindosTurnMode({ requestedPermissionMode: 'ask', prompt: '/goal ship it' });
    expect(mode).toMatchObject({ agentMode: 'goal', prompt: 'ship it', effectivePermissionMode: 'ask' });
  });

  it('leaves an ordinary prompt in the default mode at the requested level', () => {
    expect(resolveMindosTurnMode({ requestedPermissionMode: 'auto', prompt: 'hello /plan later' }))
      .toMatchObject({ agentMode: 'default', prompt: 'hello /plan later', effectivePermissionMode: 'auto' });
  });
});

describe('attachment limits', () => {
  it('names each oversized upload and ignores malformed entries', () => {
    const big = 'x'.repeat(MINDOS_AGENT_ATTACHMENT_MAX_CHARS + 1);
    const found = findOversizedUploadedFiles([{ name: 'a.txt', content: big }, { name: 'ok.txt', content: 'fine' }, null, { content: big }]);
    expect(found).toEqual([{ name: 'a.txt', chars: big.length }]);
    expect(describeMindosAttachmentLimitError(found)).toMatch(/a\.txt .* exceed the 20,000 char limit/);
  });

  it('treats a missing or non-array upload list as nothing oversized', () => {
    expect(findOversizedUploadedFiles(undefined)).toEqual([]);
    expect(findOversizedUploadedFiles('nope')).toEqual([]);
  });
});

describe('composing the final turn prompt', () => {
  const plan = resolveMindosTurnMode({ requestedMode: 'plan', requestedPermissionMode: 'ask', prompt: 'do it' }).modeContract;
  const plain = resolveMindosTurnMode({ requestedPermissionMode: 'ask', prompt: 'do it' }).modeContract;
  const skills = [{ name: 'doc-review', source: 'user-selected' as const }];
  const assistant = { id: 'writer', name: 'Writer', instructions: 'Write plainly.', skills: [], mcp: [] };

  it('puts the mode instructions first, above everything else', () => {
    const prompt = composeMindosTurnPrompt({ contextPrompt: 'CONTEXT', lane: 'external', modeContract: plan });
    expect(prompt.indexOf('## Agent Mode: Plan')).toBe(0);
    expect(prompt).toContain('CONTEXT');
  });

  it('asks the embedded agent to load the selected skill, without the assistant persona (that is in its system prompt)', () => {
    const prompt = composeMindosTurnPrompt({ contextPrompt: 'CONTEXT', lane: 'mindos-pi', modeContract: plain, selectedSkills: skills, activeAssistant: assistant });
    expect(prompt).toContain('load_skill("doc-review")');
    expect(prompt).not.toContain('Write plainly.');
  });

  it('gives external agents the assistant persona; their skill is spelled at the lane', () => {
    const prompt = composeMindosTurnPrompt({ contextPrompt: 'CONTEXT', lane: 'external', modeContract: plain, selectedSkills: skills, activeAssistant: assistant });
    expect(prompt).toContain('Write plainly.');
    expect(prompt).not.toContain('load_skill');
  });

  it('returns the context unchanged when there is no mode, skill or assistant', () => {
    expect(composeMindosTurnPrompt({ contextPrompt: 'CONTEXT', lane: 'external', modeContract: plain })).toBe('CONTEXT');
  });
});
