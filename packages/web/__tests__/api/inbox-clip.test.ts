import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestMindRoot } from '../setup';

// The capture logic lives in core (`server/handlers/web-clip.ts`, tested
// there); these cases pin the Next delegation, the Web host's document
// expansion and cache refresh. The remote fetch is the only stub.
const fetchMock = vi.hoisted(() => vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>());

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

function remoteFile(bytes: Buffer, contentType: string): Response {
  return new Response(bytes, { status: 200, headers: { 'content-type': contentType } });
}

function clipRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost/api/inbox/clip', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('/api/inbox/clip', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stores an HTTP PDF URL as a PDF file plus a source-preserving markdown companion', async () => {
    const pdfBytes = Buffer.from('%PDF-1.7\nremote paper');
    fetchMock.mockResolvedValue(new Response(pdfBytes, {
      status: 200,
      headers: {
        'content-type': 'application/pdf; charset=binary',
        'content-disposition': 'attachment; filename="Remote Paper.pdf"',
      },
    }));

    const { POST } = await import('@/app/api/inbox/clip/route');
    const res = await POST(clipRequest({ url: 'https://papers.example.com/paper?id=42' }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      title: 'Remote Paper.pdf',
      fileName: 'Inbox/Remote Paper.pdf',
      mode: 'file',
      url: 'https://papers.example.com/paper?id=42',
      contentType: 'application/pdf; charset=binary',
      byteLength: pdfBytes.length,
      companionFileName: 'Inbox/Remote Paper.md',
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://papers.example.com/paper?id=42');
    expect(fs.readFileSync(path.join(getTestMindRoot(), 'Inbox', 'Remote Paper.pdf'))).toEqual(pdfBytes);

    const companion = fs.readFileSync(path.join(getTestMindRoot(), 'Inbox', 'Remote Paper.md'), 'utf-8');
    expect(companion).toContain('source_url: https://papers.example.com/paper?id=42');
    expect(companion).toContain('captured_file: Remote Paper.pdf');
    expect(companion).toContain('Extraction status: needs review');
  });

  it('stores an HTTP image URL as an image file plus an AI-readable source companion', async () => {
    const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    fetchMock.mockResolvedValue(remoteFile(imageBytes, 'image/png'));

    const { POST } = await import('@/app/api/inbox/clip/route');
    const res = await POST(clipRequest({ url: 'https://assets.example.com/diagram.png' }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      title: 'diagram.png',
      fileName: 'Inbox/diagram.png',
      mode: 'file',
      url: 'https://assets.example.com/diagram.png',
      contentType: 'image/png',
      byteLength: imageBytes.length,
      companionFileName: 'Inbox/diagram.md',
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://assets.example.com/diagram.png');
    expect(fs.readFileSync(path.join(getTestMindRoot(), 'Inbox', 'diagram.png'))).toEqual(imageBytes);

    const companion = fs.readFileSync(path.join(getTestMindRoot(), 'Inbox', 'diagram.md'), 'utf-8');
    expect(companion).toContain('source_url: https://assets.example.com/diagram.png');
    expect(companion).toContain('captured_file: diagram.png');
    expect(companion).toContain('Content type: image/png');
  });
});
