import fs from 'fs';
import { readFile, writeFile } from './fs-ops';
import {
  appendSeparatorFor,
  insertAfterHeadingInText,
  insertLinesInText,
  replaceLinesInText,
  replaceSectionInText,
} from '@geminilight/mindos/server';
import { resolveExistingSafe } from './security';

// Text edits are core's (server/mind-root-edits.ts), shared with the file
// route and automations; this module only reads and writes the file.

/**
 * Reads a file and returns its content split into lines.
 */
export function readLines(mindRoot: string, filePath: string): string[] {
  return readFile(mindRoot, filePath).split('\n');
}

/** Inserts lines after the given 0-based index; -1 prepends. */
export function insertLines(mindRoot: string, filePath: string, afterIndex: number, lines: string[]): void {
  writeFile(mindRoot, filePath, insertLinesInText(readFile(mindRoot, filePath), afterIndex, lines));
}

/** Replaces lines startIndex..endIndex (inclusive) with newLines. */
export function updateLines(mindRoot: string, filePath: string, startIndex: number, endIndex: number, newLines: string[]): void {
  writeFile(mindRoot, filePath, replaceLinesInText(readFile(mindRoot, filePath), startIndex, endIndex, newLines));
}

/**
 * Appends content to the end of a file using fs.appendFileSync.
 * Only reads the last 8 bytes to determine separator — avoids reading the entire file.
 * This is O(1) instead of O(file-size) for the common append-to-log/journal use case.
 */
export function appendToFile(mindRoot: string, filePath: string, content: string): void {
  const absPath = resolveExistingSafe(mindRoot, filePath);
  try {
    const stat = fs.statSync(absPath);
    if (stat.size === 0) {
      // Empty file — just write content directly
      fs.appendFileSync(absPath, content, 'utf-8');
      return;
    }
    // Read last few bytes to determine if we need a newline separator.
    // Read 8 bytes to handle multi-byte UTF-8 chars (CJK = 3 bytes each).
    const readLen = Math.min(8, stat.size);
    const fd = fs.openSync(absPath, 'r');
    try {
      const buf = Buffer.alloc(readLen);
      fs.readSync(fd, buf, 0, readLen, Math.max(0, stat.size - readLen));
      const tail = buf.toString('utf-8');
      const separator = tail.endsWith('\n\n') ? '' : '\n';
      fs.appendFileSync(absPath, separator + content, 'utf-8');
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    // Fallback to read-write for edge cases (e.g., file doesn't exist yet)
    const existing = readFile(mindRoot, filePath);
    writeFile(mindRoot, filePath, existing + appendSeparatorFor(existing) + content);
  }
}

/** Inserts content after the first occurrence of a Markdown heading. */
export function insertAfterHeading(mindRoot: string, filePath: string, heading: string, content: string): void {
  writeFile(mindRoot, filePath, insertAfterHeadingInText(readFile(mindRoot, filePath), heading, content));
}

/** Replaces the content of a Markdown section identified by its heading. */
export function updateSection(mindRoot: string, filePath: string, heading: string, newContent: string): void {
  writeFile(mindRoot, filePath, replaceSectionInText(readFile(mindRoot, filePath), heading, newContent));
}
