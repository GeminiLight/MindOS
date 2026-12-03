import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteMindosPiSessionDir, mindosPiSessionDir, mindosPiSessionExists, resolveMindosPiSessionDir } from './session-store.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'mindos-pi-sessions-')); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('Pi session store', () => {
  it('keeps every host’s chat transcripts in ~/.mindos/sessions/<chat id>', () => {
    expect(mindosPiSessionDir(home, 'abc-123')).toBe(join(home, '.mindos', 'sessions', 'abc-123'));
  });

  it('sanitises ids so they cannot leave the sessions folder', () => {
    for (const id of ['../../../etc/passwd', 'a/b', 'x\\y', '..', '']) {
      const dir = mindosPiSessionDir(home, id);
      expect(dir.startsWith(join(home, '.mindos', 'sessions') + '/')).toBe(true);
      expect(dir.slice(join(home, '.mindos', 'sessions').length + 1)).not.toMatch(/[./\\]/);
    }
  });

  it('moves a transcript the Product Server kept under the old hashed folder, so the chat continues', () => {
    const legacy = join(home, '.mindos', 'pi-sessions', createHash('sha256').update('chat-1').digest('hex'));
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'session.jsonl'), '{"turn":1}\n');
    const dir = resolveMindosPiSessionDir(home, 'chat-1');
    expect(dir).toBe(mindosPiSessionDir(home, 'chat-1'));
    expect(readFileSync(join(dir, 'session.jsonl'), 'utf8')).toBe('{"turn":1}\n');
    expect(existsSync(legacy)).toBe(false);
  });

  it('never overwrites an existing transcript with the legacy one', () => {
    const current = mindosPiSessionDir(home, 'chat-2');
    mkdirSync(current, { recursive: true });
    writeFileSync(join(current, 'session.jsonl'), 'current');
    const legacy = join(home, '.mindos', 'pi-sessions', createHash('sha256').update('chat-2').digest('hex'));
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'session.jsonl'), 'legacy');
    resolveMindosPiSessionDir(home, 'chat-2');
    expect(readFileSync(join(current, 'session.jsonl'), 'utf8')).toBe('current');
  });

  it('reports and deletes persisted sessions', () => {
    expect(mindosPiSessionExists(home, 'chat-3')).toBe(false);
    expect(deleteMindosPiSessionDir(home, 'chat-3')).toBe(false);
    const dir = mindosPiSessionDir(home, 'chat-3');
    mkdirSync(dir, { recursive: true });
    expect(mindosPiSessionExists(home, 'chat-3')).toBe(false);
    writeFileSync(join(dir, 'a.jsonl'), '');
    expect(mindosPiSessionExists(home, 'chat-3')).toBe(true);
    expect(deleteMindosPiSessionDir(home, 'chat-3')).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });
});
