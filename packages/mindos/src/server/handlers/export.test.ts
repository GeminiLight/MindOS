import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { collectExportFiles, handleExportGet } from './export.js';

const archiverSpy = vi.hoisted(() => ({
  abort: null as null | ReturnType<typeof vi.fn>,
}));

// Passthrough wrapper so tests can observe archive.abort() on the instance the
// handler created without changing archiver behaviour.
vi.mock('archiver', async (importOriginal) => {
  const actual = await importOriginal<typeof import('archiver')>();
  const factory = actual.default;
  const wrapped = ((...args: Parameters<typeof factory>) => {
    const instance = factory(...args);
    archiverSpy.abort = vi.spyOn(instance, 'abort') as unknown as ReturnType<typeof vi.fn>;
    return instance;
  }) as typeof factory;
  return { ...actual, default: wrapped };
});

function mkTempMindRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mindos-test-'));
}

function cleanupMindRoot(mindRoot: string): void {
  fs.rmSync(mindRoot, { recursive: true, force: true });
}

function seedFile(mindRoot: string, relativePath: string, content: string): void {
  const abs = path.join(mindRoot, relativePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

describe('export helpers', () => {
  let mindRoot: string;

  beforeEach(() => { mindRoot = mkTempMindRoot(); });
  afterEach(() => { cleanupMindRoot(mindRoot); });

  describe('collectExportFiles', () => {
    it('collects markdown and csv files under the selected directory', () => {
      seedFile(mindRoot, 'Space/README.md', '# Space');
      seedFile(mindRoot, 'Space/data.csv', 'name,value');
      seedFile(mindRoot, 'Space/private.json', '{"skip":true}');
      seedFile(mindRoot, 'Space/Nested/note.md', 'hello');

      const files = collectExportFiles(mindRoot, 'Space')
        .sort((a, b) => a.relativePath.localeCompare(b.relativePath));

      // Entries carry the on-disk path so the export route can stream them;
      // contents are no longer buffered up front.
      expect(files.map((file) => file.relativePath)).toEqual(['data.csv', 'Nested/note.md', 'README.md']);
      expect(files.map((file) => fs.readFileSync(file.absPath, 'utf-8'))).toEqual(['name,value', 'hello', '# Space']);
      for (const file of files) {
        expect(path.isAbsolute(file.absPath)).toBe(true);
        expect(file).not.toHaveProperty('content');
      }
    });

    it('skips files the process cannot read instead of failing the export', () => {
      seedFile(mindRoot, 'Space/ok.md', 'readable');
      seedFile(mindRoot, 'Space/locked.md', 'unreadable');
      fs.chmodSync(path.join(mindRoot, 'Space/locked.md'), 0o000);

      try {
        const files = collectExportFiles(mindRoot, 'Space');
        // Root can read anything regardless of mode bits; only assert when the
        // permission actually applies.
        if (process.getuid?.() !== 0) {
          expect(files.map((file) => file.relativePath)).toEqual(['ok.md']);
        } else {
          expect(files.map((file) => file.relativePath).sort()).toEqual(['locked.md', 'ok.md']);
        }
      } finally {
        fs.chmodSync(path.join(mindRoot, 'Space/locked.md'), 0o644);
      }
    });

    it('rejects traversal before checking directories outside mindRoot', () => {
      const outsideDir = path.join(path.dirname(mindRoot), `mindos-export-outside-${Date.now()}`);
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.writeFileSync(path.join(outsideDir, 'leak.md'), 'outside', 'utf-8');

      try {
        expect(() => collectExportFiles(mindRoot, path.relative(mindRoot, outsideDir))).toThrow('Access denied');
      } finally {
        fs.rmSync(outsideDir, { recursive: true, force: true });
      }
    });

    it('rejects export roots that resolve through symlinks outside mindRoot', () => {
      const outsideDir = path.join(path.dirname(mindRoot), `mindos-export-linked-${Date.now()}`);
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.writeFileSync(path.join(outsideDir, 'leak.md'), 'outside', 'utf-8');
      fs.symlinkSync(outsideDir, path.join(mindRoot, 'Linked'), 'dir');

      try {
        expect(() => collectExportFiles(mindRoot, 'Linked')).toThrow('Access denied');
      } finally {
        fs.rmSync(outsideDir, { recursive: true, force: true });
      }
    });
  });
});

describe('handleExportGet zip streaming', () => {
  let mindRoot: string;

  beforeEach(() => {
    mindRoot = mkTempMindRoot();
    seedFile(mindRoot, 'Space/a.md', '# A\n\nSee [[b]]');
    seedFile(mindRoot, 'Space/sub/b.md', '# B');
    seedFile(mindRoot, 'Space/sub/data.csv', 'x,y\n1,2');
    seedFile(mindRoot, 'Space/INSTRUCTION.md', 'skipped system file');
    seedFile(mindRoot, 'Space/.hidden.md', 'skipped dotfile');
    seedFile(mindRoot, 'Space/image.png', 'binary not exported');
  });
  afterEach(() => {
    archiverSpy.abort = null;
    vi.restoreAllMocks();
    cleanupMindRoot(mindRoot);
  });

  async function readAll(body: unknown): Promise<Buffer> {
    return Buffer.from(await new Response(body as ReadableStream).arrayBuffer());
  }

  function exportZip(signal: AbortSignal) {
    return handleExportGet(new URLSearchParams({ path: 'Space', format: 'zip' }), signal, { mindRoot });
  }

  it('streams entries from disk instead of buffering them through readFileSync', async () => {
    const readSpy = vi.spyOn(fs, 'readFileSync');

    const res = await exportZip(new AbortController().signal);
    expect(res.status).toBe(200);
    const body = await readAll(res.body);

    const roots = [mindRoot, fs.realpathSync(mindRoot)];
    const bufferedReads = readSpy.mock.calls
      .map((call) => String(call[0]))
      .filter((target) => roots.some((root) => target.startsWith(root)) && /\.(md|csv)$/.test(target));
    expect(bufferedReads).toEqual([]);

    const text = body.toString('latin1');
    for (const entry of ['a.md', 'sub/b.md', 'sub/data.csv']) expect(text).toContain(entry);
    for (const skipped of ['INSTRUCTION.md', '.hidden.md', 'image.png']) expect(text).not.toContain(skipped);
    expect(archiverSpy.abort).not.toHaveBeenCalled();
  });

  it('aborts the archive when the client already disconnected', async () => {
    const controller = new AbortController();
    controller.abort();

    const res = await exportZip(controller.signal);

    expect(archiverSpy.abort).toHaveBeenCalledTimes(1);
    const settled = await Promise.race([
      readAll(res.body).then(() => 'ended', () => 'errored'),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 5_000)),
    ]);
    expect(settled).not.toBe('hung');
  });

  it('aborts an in-flight archive when the signal fires mid-stream', async () => {
    const controller = new AbortController();

    const res = await exportZip(controller.signal);
    expect(res.status).toBe(200);
    controller.abort();

    expect(archiverSpy.abort).toHaveBeenCalledTimes(1);
    const settled = await Promise.race([
      readAll(res.body).then(() => 'ended', () => 'errored'),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 5_000)),
    ]);
    expect(settled).not.toBe('hung');
  });
});
