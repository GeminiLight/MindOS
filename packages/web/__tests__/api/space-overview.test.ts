import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { seedFile } from '../setup';
import { invalidateCache } from '../../lib/fs';

// Both halves are served by the shared route table against the real test mind root;
// the core route tests cover generation with a configured model.

const { GET, POST } = await import('@/app/api/space-overview/route');

describe('GET /api/space-overview', () => {
  it('returns 400 without space param', async () => {
    const req = new NextRequest('http://localhost/api/space-overview');
    const res = await GET(req);
    expect(res.status).toBe(400);
  });

  it('returns file count for a seeded space', async () => {
    seedFile('Research/file1.md', '# File 1');
    seedFile('Research/file2.md', '# File 2');
    seedFile('Other/file3.md', '# not counted');
    invalidateCache();

    const req = new NextRequest('http://localhost/api/space-overview?space=Research');
    const res = await GET(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.fileCount).toBe(2);
  });

  it('reports zero files for a space that does not exist', async () => {
    invalidateCache();
    const res = await GET(new NextRequest('http://localhost/api/space-overview?space=Missing'));
    expect(res.status).toBe(200);
    expect((await res.json()).fileCount).toBe(0);
  });
});

describe('POST /api/space-overview', () => {
  it('returns 400 without space field', async () => {
    const req = new NextRequest('http://localhost/api/space-overview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('answers 401 no_api_key when the Web settings have no model', async () => {
    seedFile('Research/file1.md', '# File 1');
    invalidateCache();
    const req = new NextRequest('http://localhost/api/space-overview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ space: 'Research' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
    const data = await res.json();
    expect(data.code).toBe('no_api_key');
  });
});
