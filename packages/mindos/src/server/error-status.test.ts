import { describe, expect, it } from 'vitest';
import { assertNotProtected, resolveExistingSafe, resolveSafe } from '../foundation/security/index.js';
import { errorResponse } from './response.js';

/**
 * A rejected path is a 403 because the error says so, not because a handler
 * matched "Access denied" in its message. Path checks used to throw a 400
 * VALIDATION_ERROR, and every handler (and the Web host) re-guessed 403 from
 * the text, so the same error could return different statuses per route.
 */

function caught(fn: () => unknown): unknown {
  try { fn(); } catch (error) { return error; }
  throw new Error('expected a throw');
}

describe('statuses come from the error', () => {
  it('path escapes and protected files are 403 FORBIDDEN', () => {
    for (const error of [
      caught(() => resolveSafe('/root', '../outside.md')),
      caught(() => resolveSafe('/root', '/etc/passwd')),
      caught(() => resolveExistingSafe('/root', '../../x')),
      caught(() => assertNotProtected('INSTRUCTION.md', 'deleted')),
    ]) {
      expect(error).toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    }
  });

  it('an invalid file name is bad input, not an access violation', () => {
    expect(caught(() => resolveSafe('/root', 'Space/CON'))).toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });
  });

  it('errorResponse uses the status an error carries, and the fallback otherwise', () => {
    expect(errorResponse(caught(() => resolveSafe('/root', '../x')))).toEqual({ status: 403, body: { error: 'Access denied' }, headers: undefined });
    expect(errorResponse(Object.assign(new Error('gone'), { statusCode: 404 }))).toMatchObject({ status: 404, body: { error: 'gone' } });
    expect(errorResponse(new Error('boom'))).toMatchObject({ status: 500, body: { error: 'boom' } });
    expect(errorResponse(new Error('bad'), 400)).toMatchObject({ status: 400 });
  });

  it('ignores a statusCode that is not an HTTP error status', () => {
    expect(errorResponse(Object.assign(new Error('odd'), { statusCode: 200 }))).toMatchObject({ status: 500 });
    expect(errorResponse(Object.assign(new Error('odd'), { statusCode: '403' }))).toMatchObject({ status: 500 });
  });
});

describe('knowledgeErrorResponse', () => {
  it('answers a carried status first, and never echoes a 403 message', async () => {
    const { knowledgeErrorResponse } = await import('./response.js');
    expect(knowledgeErrorResponse(caught(() => resolveSafe('/root', '../secret')))).toEqual({ status: 403, body: { error: 'Access denied' } });
    expect(knowledgeErrorResponse(Object.assign(new Error('Heading not found: "X"'), { statusCode: 404 }))).toMatchObject({ status: 404, body: { error: 'Heading not found: "X"' } });
  });

  it('classifies plain Node errors by errno', async () => {
    const { knowledgeErrorResponse } = await import('./response.js');
    expect(knowledgeErrorResponse(new Error("ENOENT: no such file or directory, open '/x'"))).toMatchObject({ status: 404 });
    expect(knowledgeErrorResponse(new Error('EEXIST: file already exists'))).toMatchObject({ status: 409 });
    expect(knowledgeErrorResponse(new Error('EACCES: permission denied'))).toMatchObject({ status: 403 });
    expect(knowledgeErrorResponse(new Error('disk on fire'))).toMatchObject({ status: 500, body: { error: 'disk on fire' } });
    expect(knowledgeErrorResponse(new Error('Missing content'), { badRequest: /missing/i })).toMatchObject({ status: 400 });
  });
});
