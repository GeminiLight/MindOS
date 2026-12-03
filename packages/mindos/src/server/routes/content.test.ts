import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMindosApp } from '../app.js';
import { createDefaultMindosHttpServices, type MindosHttpServices } from '../services.js';

/**
 * Content routes (inbox clip, file import, export, lint, dreaming) served by
 * the Product Server's default services. They used to exist only in the Next
 * host, so an npm install answered 404 for each of them.
 */

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'mindos-content-routes-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function seed(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

function makeServices(root: string, extra: Partial<MindosHttpServices> = {}): MindosHttpServices {
  const services = createDefaultMindosHttpServices({
    homeDir: root,
    readSettings: () => ({ mindRoot: root }),
  });
  cleanups.push(() => services.dispose?.());
  return { ...services, ...extra };
}

function productApp(services: MindosHttpServices) {
  return createMindosApp({ services, auth: 'host', staticFallback: false });
}

function post(path: string, body: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('content routes on the Product Server default services', () => {
  it('serves every content route instead of answering 404', async () => {
    const root = makeRoot();
    seed(root, 'Space/a.md', '# A\n');
    const app = productApp(makeServices(root));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html><head><title>T</title></head><body><p>hi</p></body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    })));

    const probes: Array<[string, Request]> = [
      ['POST /api/inbox/clip', post('/api/inbox/clip', { url: 'https://example.com/post' })],
      ['POST /api/file/import', post('/api/file/import', { files: [] })],
      ['GET /api/export', new Request('http://localhost/api/export?path=Space/a.md&format=md')],
      ['GET /api/lint', new Request('http://localhost/api/lint')],
      ['GET /api/dreaming', new Request('http://localhost/api/dreaming')],
      ['POST /api/dreaming', post('/api/dreaming', { dryRun: true })],
    ];
    for (const [label, request] of probes) {
      const res = await app.fetch(request);
      expect(res.status, label).not.toBe(404);
      expect(res.status, label).toBeLessThan(400);
    }
  });
});

describe('POST /api/inbox/clip', () => {
  it('clips an HTML article into Inbox as markdown with source frontmatter', async () => {
    const root = makeRoot();
    const onChanged = vi.fn();
    const app = productApp(makeServices(root, { knowledgeWrites: { onChanged } }));
    const html = `<html><head><title>Readable Post</title></head><body><article><h1>Readable Post</h1>
      <p>${'Long enough paragraph for readability to keep it. '.repeat(8)}</p></article></body></html>`;
    const fetchMock = vi.fn(async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.fetch(post('/api/inbox/clip', { url: 'https://blog.example.com/post' }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, title: 'Readable Post', fileName: 'Inbox/Readable Post.md', mode: 'article', url: 'https://blog.example.com/post' });
    expect(body.wordCount).toBeGreaterThan(10);
    const saved = readFileSync(join(root, 'Inbox', 'Readable Post.md'), 'utf-8');
    expect(saved).toContain('source_url: https://blog.example.com/post');
    expect(saved).toContain('# Readable Post');
    expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ treeChanged: true }));
  });

  it('stores a remote image plus a source companion', async () => {
    const root = makeRoot();
    const app = productApp(makeServices(root));
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } })));

    const res = await app.fetch(post('/api/inbox/clip', { url: 'https://assets.example.com/diagram.png' }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      fileName: 'Inbox/diagram.png',
      companionFileName: 'Inbox/diagram.md',
      mode: 'file',
      contentType: 'image/png',
      byteLength: bytes.length,
    });
    expect(readFileSync(join(root, 'Inbox', 'diagram.png'))).toEqual(bytes);
    const companion = readFileSync(join(root, 'Inbox', 'diagram.md'), 'utf-8');
    expect(companion).toContain('captured_file: diagram.png');
    expect(companion).toContain('Content type: image/png');
  });

  it('falls back to a link note when the page cannot be fetched', async () => {
    const root = makeRoot();
    const app = productApp(makeServices(root));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));

    const res = await app.fetch(post('/api/inbox/clip', { url: 'https://x.com/someone/status/1' }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, mode: 'link' });
    expect(existsSync(join(root, body.fileName))).toBe(true);
  });

  it('rejects missing, non-http and private-network URLs with 400', async () => {
    const root = makeRoot();
    const app = productApp(makeServices(root));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    for (const body of [{}, { url: 42 }, { url: 'ftp://example.com/a' }, { url: 'http://127.0.0.1:8080/' }, { url: 'http://localhost/' }]) {
      const res = await app.fetch(post('/api/inbox/clip', body));
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await res.json()).error).toBeTruthy();
    }
    const invalid = await app.fetch(new Request('http://localhost/api/inbox/clip', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' }));
    expect(invalid.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 422 when a redirect points into the private network', async () => {
    const root = makeRoot();
    const app = productApp(makeServices(root));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://10.0.0.5/admin' } })));

    const res = await app.fetch(post('/api/inbox/clip', { url: 'https://example.com/redirect' }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/unsafe/i);
  });

  it('keeps the extension and Web UI behind the route auth on the standalone server', async () => {
    const root = makeRoot();
    const services = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => ({ mindRoot: root, authToken: 'secret-token' }) });
    cleanups.push(() => services.dispose?.());
    const app = createMindosApp({ services, staticFallback: false });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));

    const anonymous = await app.fetch(post('/api/inbox/clip', { url: 'https://example.com/a' }));
    expect(anonymous.status).toBe(401);

    const withBearer = await app.fetch(new Request('http://localhost/api/inbox/clip', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer secret-token' },
      body: JSON.stringify({ url: 'https://example.com/a' }),
    }));
    expect(withBearer.status).toBe(200);
    expect(withBearer.headers.get('access-control-allow-origin')).toBe('*');
  });
});

describe('POST /api/file/import', () => {
  it('converts text files to markdown, writes binaries raw, renames on conflict and updates the space README', async () => {
    const root = makeRoot();
    seed(root, 'Notes/README.md', '# Notes');
    seed(root, 'Notes/todo.md', 'existing');
    const onChanged = vi.fn();
    const app = productApp(makeServices(root, { knowledgeWrites: { onChanged } }));
    const png = Buffer.from([1, 2, 3, 4]);

    const res = await app.fetch(post('/api/file/import', {
      targetSpace: '/Notes/',
      files: [
        { name: 'todo.txt', content: 'buy milk' },
        { name: 'pic.png', content: png.toString('base64'), encoding: 'base64' },
        { name: '', content: 'x' },
        { name: 'bad', content: 42 },
      ],
    }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.created).toEqual([
      { original: 'todo.txt', path: 'Notes/todo-1.md' },
      { original: 'pic.png', path: 'Notes/pic.png' },
    ]);
    expect(body.errors).toEqual([
      { name: '(empty)', error: 'name must not be empty' },
      { name: 'bad', error: 'name and content must be strings' },
    ]);
    expect(body.updatedFiles).toEqual(['Notes/README.md']);
    expect(readFileSync(join(root, 'Notes/todo-1.md'), 'utf-8')).toBe('# Todo\n\nbuy milk');
    expect(readFileSync(join(root, 'Notes/pic.png'))).toEqual(png);
    expect(readFileSync(join(root, 'Notes/README.md'), 'utf-8')).toContain('- [todo-1.md](./todo-1.md)');
    expect(onChanged).toHaveBeenCalledWith({ treeChanged: true, paths: ['Notes/todo-1.md', 'Notes/pic.png', 'Notes/README.md'] });
  });

  it('skips or overwrites existing files when asked', async () => {
    const root = makeRoot();
    seed(root, 'a.md', 'old');
    const app = productApp(makeServices(root));

    const skip = await (await app.fetch(post('/api/file/import', { conflict: 'skip', organize: false, files: [{ name: 'a.md', content: 'new' }] }))).json();
    expect(skip.skipped).toEqual([{ name: 'a.md', reason: 'file exists' }]);
    expect(readFileSync(join(root, 'a.md'), 'utf-8')).toBe('old');

    const overwrite = await (await app.fetch(post('/api/file/import', { conflict: 'overwrite', files: [{ name: 'a.md', content: 'new' }] }))).json();
    expect(overwrite.created).toEqual([{ original: 'a.md', path: 'a.md' }]);
    expect(readFileSync(join(root, 'a.md'), 'utf-8')).toBe('new');
  });

  it('rejects malformed requests with 400 and bad base64 per file', async () => {
    const root = makeRoot();
    const app = productApp(makeServices(root));

    expect((await app.fetch(post('/api/file/import', { files: 'nope' }))).status).toBe(400);
    expect((await app.fetch(post('/api/file/import', { files: Array.from({ length: 21 }, (_, i) => ({ name: `${i}.md`, content: '' })) }))).status).toBe(400);
    expect((await app.fetch(post('/api/file/import', [1, 2]))).status).toBe(400);

    const bad = await (await app.fetch(post('/api/file/import', { files: [{ name: 'x.png', content: '@@@', encoding: 'base64' }] }))).json();
    expect(bad.errors).toEqual([{ name: 'x.png', error: 'Invalid base64 content' }]);
  });

  it('refuses to write outside the mind root', async () => {
    const root = makeRoot();
    const app = productApp(makeServices(root));
    const body = await (await app.fetch(post('/api/file/import', { targetSpace: '../escape', files: [{ name: 'a.md', content: 'x' }] }))).json();
    expect(body.created).toEqual([]);
    expect(body.errors).toHaveLength(1);
    expect(existsSync(join(root, '..', 'escape', 'a.md'))).toBe(false);
  });
});

describe('GET /api/export', () => {
  it('exports a single file as markdown and as standalone html', async () => {
    const root = makeRoot();
    seed(root, 'notes..md', '# Dotted\n\nSee [[Other Note]]');
    const app = productApp(makeServices(root));

    const md = await app.fetch(new Request('http://localhost/api/export?path=notes..md&format=md'));
    expect(md.status).toBe(200);
    expect(md.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(md.headers.get('content-disposition')).toBe('attachment; filename="notes..md"');
    expect(await md.text()).toBe('# Dotted\n\nSee [[Other Note]]');

    const html = await app.fetch(new Request('http://localhost/api/export?path=notes..md&format=html'));
    expect(html.status).toBe(200);
    expect(html.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const text = await html.text();
    expect(text).toContain('<!DOCTYPE html>');
    expect(text).toContain('<h1>Dotted</h1>');
    expect(text).toContain('<a href="Other%20Note.html">Other Note</a>');
  });

  it('streams a zip of a space and 404s when nothing is exportable', async () => {
    const root = makeRoot();
    seed(root, 'Space/a.md', '# A');
    seed(root, 'Space/sub/b.csv', 'x,y');
    seed(root, 'Space/INSTRUCTION.md', 'skip');
    seed(root, 'Empty/INSTRUCTION.md', 'skip');
    const app = productApp(makeServices(root));

    const zip = await app.fetch(new Request('http://localhost/api/export?path=Space&format=zip-html'));
    expect(zip.status).toBe(200);
    expect(zip.headers.get('content-type')).toBe('application/zip');
    expect(zip.headers.get('content-disposition')).toMatch(/^attachment; filename="Space-\d{4}-\d{2}-\d{2}\.zip"$/);
    const bytes = Buffer.from(await zip.arrayBuffer());
    expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const latin = bytes.toString('latin1');
    expect(latin).toContain('a.html');
    expect(latin).toContain('sub/b.csv');
    expect(latin).not.toContain('INSTRUCTION');

    const empty = await app.fetch(new Request('http://localhost/api/export?path=Empty&format=zip'));
    expect(empty.status).toBe(404);
  });

  it('rejects missing paths, unknown formats, absolute paths and traversal', async () => {
    const root = makeRoot();
    const app = productApp(makeServices(root));

    expect((await app.fetch(new Request('http://localhost/api/export?format=md'))).status).toBe(400);
    expect((await app.fetch(new Request('http://localhost/api/export?path=a.md&format=pdf'))).status).toBe(400);
    expect((await app.fetch(new Request('http://localhost/api/export?path=/etc/passwd&format=md'))).status).toBe(400);
    const traversal = await app.fetch(new Request('http://localhost/api/export?path=../secret.md&format=md'));
    expect(traversal.status).toBe(403);
    expect((await traversal.json()).error).toContain('Access denied');
  });
});

describe('GET /api/lint and /api/dreaming', () => {
  it('reports broken links, orphans and empty files, scoped by space', async () => {
    const root = makeRoot();
    seed(root, 'Space/a.md', `# A\n\n${'Body text long enough to not be empty. '.repeat(3)}\n[[missing]]`);
    seed(root, 'Space/b.md', 'tiny');
    seed(root, 'Other/c.md', `# C\n\n${'Body text long enough to not be empty. '.repeat(3)}`);
    const app = productApp(makeServices(root));

    const res = await app.fetch(new Request('http://localhost/api/lint?space=Space'));
    const report = await res.json();

    expect(res.status).toBe(200);
    expect(report.scope).toBe('Space');
    expect(report.stats.totalFiles).toBe(2);
    expect(report.brokenLinks).toEqual([{ source: 'Space/a.md', target: 'missing', line: 4 }]);
    expect(report.empty).toEqual(['Space/b.md']);
    expect(report.orphans.map((o: { path: string }) => o.path).sort()).toEqual(['Space/a.md', 'Space/b.md']);
    expect(report.healthScore).toBeLessThan(100);
  });

  it('runs dreaming, writes review artifacts and returns the latest run', async () => {
    const root = makeRoot();
    seed(root, 'a.md', '# A\n\n[[ghost]]');
    const app = productApp(makeServices(root));

    expect(await (await app.fetch(new Request('http://localhost/api/dreaming'))).json()).toEqual({ latest: null });

    const dry = await (await app.fetch(post('/api/dreaming', { dryRun: true }))).json();
    expect(dry.artifacts).toBeUndefined();
    expect(existsSync(join(root, '.mindos', 'dreaming', 'latest.json'))).toBe(false);

    const run = await (await app.fetch(post('/api/dreaming', { space: '  ' }))).json();
    expect(run.proposals.some((p: { type: string }) => p.type === 'repair_broken_link')).toBe(true);
    expect(existsSync(join(root, '.mindos', 'dreaming', 'latest.json'))).toBe(true);

    const latest = await (await app.fetch(new Request('http://localhost/api/dreaming'))).json();
    expect(latest.latest.id).toBe(run.id);
  });
});
