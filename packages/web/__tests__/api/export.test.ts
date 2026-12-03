import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { seedFile } from '../setup';
import { GET } from '../../app/api/export/route';

// The export logic (single-file md/html, streamed zip, abort on disconnect)
// lives in core (`packages/mindos/src/server/handlers/export.ts` and its
// tests); these cases pin the Next delegation.
async function readAll(res: Response): Promise<Buffer> {
  return Buffer.from(await res.arrayBuffer());
}

describe('GET /api/export', () => {
  it('exports files whose names legitimately contain double dots', async () => {
    seedFile('notes..md', '# Dotted');

    const res = await GET(new NextRequest('http://localhost/api/export?path=notes..md&format=md'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(await res.text()).toBe('# Dotted');
  });

  it('still blocks actual traversal through the core safe resolver', async () => {
    const res = await GET(new NextRequest('http://localhost/api/export?path=../secret.md&format=md'));

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('Access denied') });
  });

  it('answers 500 through the Web error policy when the file does not exist', async () => {
    const res = await GET(new NextRequest('http://localhost/api/export?path=missing.md&format=md'));

    expect(res.status).toBe(500);
    expect((await res.json()).error).toBeTruthy();
  });

  it('streams a zip archive of a space and converts markdown for zip-html', async () => {
    seedFile('Space/a.md', '# A\n\nSee [[b]]');
    seedFile('Space/sub/b.md', '# B');
    seedFile('Space/INSTRUCTION.md', 'skipped system file');

    const zip = await GET(new NextRequest('http://localhost/api/export?path=Space&format=zip'));
    expect(zip.status).toBe(200);
    expect(zip.headers.get('content-type')).toBe('application/zip');
    expect(zip.headers.get('content-disposition')).toContain('Space-');
    const body = await readAll(zip);
    expect(body.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(body.toString('latin1')).toContain('sub/b.md');
    expect(body.toString('latin1')).not.toContain('INSTRUCTION.md');

    const html = (await readAll(await GET(new NextRequest('http://localhost/api/export?path=Space&format=zip-html')))).toString('latin1');
    expect(html).toContain('a.html');
    expect(html).not.toContain('a.md');
  });

  it('returns 404 when the directory has nothing exportable', async () => {
    seedFile('Empty/INSTRUCTION.md', 'only system files');

    const res = await GET(new NextRequest('http://localhost/api/export?path=Empty&format=zip'));

    expect(res.status).toBe(404);
  });
});
