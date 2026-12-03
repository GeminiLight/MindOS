import path from 'node:path';
import { detectSourcePlatform } from '../../foundation/shared/capture/source-platforms.js';
import { serializeMarkdownFrontmatter } from '../../foundation/shared/markdown/frontmatter.js';
import { json, type MindosServerResponse } from '../response.js';
import type { MindosHttpServices } from '../services.js';
import { handleInboxPost, type InboxSaveInput, type InboxSaveResult } from './inbox.js';
import {
  createDefaultInboxDocumentExtractors,
  expandInboxDocumentCaptures,
  productInboxDocumentExtractorOptions,
} from './inbox-document-capture.js';
import {
  captureUrl,
  createFallbackWebClip,
  isSafeHttpUrlForFetch,
  isValidUrl,
  type UrlCaptureResult,
  type WebFileCaptureResult,
} from './web-clip.js';

/**
 * `POST /api/inbox/clip { url, expectedRootId? }`: captures a public web page
 * (article → markdown) or a remote PDF / image (original + markdown
 * companion) into the Inbox. Used by the Web capture box and the browser
 * extension. A page that cannot be fetched still lands as a link note; an
 * unsafe target (private network, also after redirects) is refused.
 */

export type InboxClipPayload =
  | {
    ok: true;
    title: string;
    fileName: string;
    companionFileName?: string;
    wordCount: number;
    siteName: string | null;
    url: string;
    mode: UrlCaptureResult['mode'];
    contentType?: string;
    byteLength?: number;
  }
  | { ok: false; error: string; skipped?: InboxSaveResult['skipped'] }
  | { error: string };

type InboxClipServices = Pick<MindosHttpServices, 'mindRoot' | 'knowledgeWrites' | 'documentExtraction' | 'runtimeRoot'>;

export async function handleInboxClipPost(
  body: unknown,
  services: InboxClipServices,
): Promise<MindosServerResponse<InboxClipPayload>> {
  const mindRoot = services.mindRoot.trim();
  if (!mindRoot) {
    return json({ error: 'MIND_ROOT is not configured' }, { status: 400 });
  }

  const { url, expectedRootId } = (body && typeof body === 'object' ? body : {}) as { url?: unknown; expectedRootId?: unknown };
  if (!url || typeof url !== 'string') {
    return json({ error: 'Request body must contain a url string' }, { status: 400 });
  }
  if (!isValidUrl(url)) {
    return json({ error: 'Invalid URL — only http:// and https:// are supported' }, { status: 400 });
  }
  if (!isSafeHttpUrlForFetch(url)) {
    return json({ error: 'Unsafe URL — local and private network addresses are not supported' }, { status: 400 });
  }

  try {
    let clip: UrlCaptureResult;
    try {
      clip = await captureUrl(url);
    } catch (clipError) {
      // An unsafe redirect is a refusal, not a fetch failure: never fall back to a link note.
      if (clipError instanceof Error && /unsafe/i.test(clipError.message)) throw clipError;
      clip = createFallbackWebClip(url);
    }

    const files = await buildInboxClipFiles(clip, services);
    const response = handleInboxPost(
      { files, source: 'web-clipper', ...(expectedRootId !== undefined ? { expectedRootId } : {}) },
      { mindRoot },
    );
    if (response.status >= 400 || !isInboxSaveResult(response.body)) {
      const error = response.body && typeof response.body === 'object' && 'error' in response.body
        ? String((response.body as { error?: unknown }).error ?? 'Web clip could not be saved')
        : 'Web clip could not be saved';
      return json({ ok: false, error }, { status: response.status >= 400 ? response.status : 422 });
    }

    const result = response.body;
    if (result.saved.length > 0) {
      services.knowledgeWrites?.onChanged?.({ treeChanged: true, paths: result.saved.map((item) => item.path) });
    }
    if (result.saved.length === 0) {
      const reason = result.skipped[0]?.reason ?? 'Web clip could not be saved';
      return json({ ok: false, error: reason, skipped: result.skipped }, { status: 422 });
    }

    const savedFile = result.saved.find((item) => item.original === clip.fileName) ?? result.saved[0];
    const companionName = clip.mode === 'file' ? companionMarkdownName(clip.fileName) : null;
    const savedCompanion = companionName ? result.saved.find((item) => item.original === companionName) : undefined;

    return json({
      ok: true,
      title: clip.title,
      fileName: savedFile?.path ?? clip.fileName,
      ...(savedCompanion ? { companionFileName: savedCompanion.path } : {}),
      wordCount: clip.wordCount,
      siteName: clip.siteName,
      url: clip.url,
      mode: clip.mode,
      ...(clip.mode === 'file' ? { contentType: clip.contentType, byteLength: clip.byteLength } : {}),
    });
  } catch (err) {
    if (err instanceof Error) return json({ error: err.message }, { status: 422 });
    throw err;
  }
}

/**
 * The host's document expansion when it has one (the Web host resolves its
 * own extractor scripts); otherwise the Product Server extractors.
 */
async function expandCapturedFile(file: InboxSaveInput, services: InboxClipServices): Promise<InboxSaveInput[]> {
  const expand = services.knowledgeWrites?.expandInboxFiles;
  if (expand) return expand([file]);
  const extractors = createDefaultInboxDocumentExtractors(productInboxDocumentExtractorOptions({
    ...services.documentExtraction,
    runtimeRoot: services.documentExtraction?.runtimeRoot ?? services.runtimeRoot,
  }));
  return (await expandInboxDocumentCaptures([file], extractors)).files.map(toInboxSaveInput);
}

async function buildInboxClipFiles(clip: UrlCaptureResult, services: InboxClipServices): Promise<InboxSaveInput[]> {
  if (clip.mode !== 'file') {
    return [{ name: clip.fileName, content: clip.markdown }];
  }

  const original: InboxSaveInput = { name: clip.fileName, content: clip.contentBase64, encoding: 'base64' };
  const expanded = await expandCapturedFile(original, services);
  const companionName = companionMarkdownName(clip.fileName);
  const companionIndex = expanded.findIndex((file) => file.name === companionName && file.encoding === 'text');

  if (companionIndex >= 0) {
    const extracted = expanded[companionIndex]!;
    expanded[companionIndex] = {
      ...extracted,
      content: buildWebFileCompanionMarkdown(clip, extracted.content),
      encoding: 'text',
    };
    return expanded.map(toInboxSaveInput);
  }

  return [
    ...expanded,
    { name: companionName, content: buildWebFileCompanionMarkdown(clip), encoding: 'text' as const },
  ].map(toInboxSaveInput);
}

function toInboxSaveInput(file: { name: string; content: string; encoding?: string }): InboxSaveInput {
  return {
    name: file.name,
    content: file.content,
    ...(file.encoding === 'base64' || file.encoding === 'text' ? { encoding: file.encoding } : {}),
  };
}

function buildWebFileCompanionMarkdown(clip: WebFileCaptureResult, extractedMarkdown?: string): string {
  const platform = detectSourcePlatform(clip.url);
  const capturedAt = new Date();
  const frontmatter = serializeMarkdownFrontmatter({
    title: clip.title,
    type: 'material',
    status: 'active',
    created: formatLocalDate(capturedAt),
    source_type: 'web',
    source_url: clip.url,
    source_platform: platform?.id,
    site: clip.siteName ?? undefined,
    captured_at: capturedAt.toISOString(),
    captured_file: clip.fileName,
    content_type: clip.contentType,
  });
  const body = extractedMarkdown?.trim() || [
    `# ${clip.title}`,
    '',
    `> Source: ${clip.url}`,
    `> Captured file: ${clip.fileName}`,
    `> Content type: ${clip.contentType}`,
    `> Size: ${formatBytes(clip.byteLength)}`,
    '',
    '_The original file is preserved in Inbox._',
  ].join('\n');

  return `${frontmatter}${body}\n`;
}

function companionMarkdownName(fileName: string): string {
  const ext = path.extname(fileName);
  const stem = (ext ? fileName.slice(0, -ext.length) : fileName).trim() || 'web-clip';
  return `${stem}.md`;
}

function formatLocalDate(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(kib >= 10 ? 0 : 1)} KB`;
  const mib = kib / 1024;
  return `${mib.toFixed(mib >= 10 ? 0 : 1)} MB`;
}

function isInboxSaveResult(body: unknown): body is InboxSaveResult {
  return Boolean(body && typeof body === 'object' && Array.isArray((body as InboxSaveResult).saved) && Array.isArray((body as InboxSaveResult).skipped));
}
