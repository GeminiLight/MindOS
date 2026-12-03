export type MindosServerResponse<T = unknown> = {
  status: number;
  body?: T;
  headers?: Record<string, string>;
  /** `false` omits the wildcard CORS headers (scoped participant routes must never be readable cross-origin). */
  cors?: false;
};

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
};

export function json<T>(body: T, init: { status?: number; headers?: Record<string, string> } = {}): MindosServerResponse<T> {
  return {
    status: init.status ?? 200,
    body,
    headers: init.headers,
  };
}

export function noContent(headers?: Record<string, string>): MindosServerResponse<undefined> {
  return {
    status: 204,
    headers,
  };
}

export function publicCacheHeaders(seconds: number, etag?: string): Record<string, string> {
  return {
    'Cache-Control': `public, max-age=${seconds}`,
    ...(etag ? { ETag: etag } : {}),
  };
}

export function privateCacheHeaders(seconds: number): Record<string, string> {
  return {
    'Cache-Control': `private, max-age=${seconds}`,
  };
}

/**
 * For authenticated, mutable resources (file lists, graph, bootstrap): the
 * browser must revalidate every time, but may still get a cheap 304 when the
 * ETag matches. `public, max-age` would let the browser serve stale lists for
 * a minute after the user just saved a file.
 */
export function revalidateCacheHeaders(etag: string): Record<string, string> {
  return {
    'Cache-Control': 'private, no-cache',
    ETag: etag,
  };
}

/** The HTTP status an error carries (AppError, KnowledgeEditError, ProtectedFileError …), when it is a 4xx/5xx. */
export function errorStatus(error: unknown): number | undefined {
  const status = error && typeof error === 'object' ? (error as { statusCode?: unknown }).statusCode : undefined;
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined;
}

/**
 * `{ error }` with the status the error carries, else `fallbackStatus`. A 403
 * answers only "Access denied": path rejections name paths outside the root.
 */
export function errorResponse(error: unknown, fallbackStatus = 500): MindosServerResponse<{ error: string }> {
  const status = errorStatus(error) ?? fallbackStatus;
  if (status === 403) return json({ error: 'Access denied' }, { status });
  const message = error instanceof Error ? error.message : String(error || 'Unknown error');
  return json({ error: message }, { status });
}

/**
 * The response for an error from a knowledge-base operation. An error that
 * carries an HTTP status (path rejections, protected files, edit range and
 * heading errors) answers with it; plain Node errors are classified by their
 * errno text. A 403 never echoes the message: it can name paths outside the root.
 */
export function knowledgeErrorResponse(
  error: unknown,
  options: { badRequest?: RegExp } = {},
): MindosServerResponse<{ error: string }> {
  const message = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  const status = errorStatus(error);
  if (status === 403) return json({ error: 'Access denied' }, { status });
  if (status) return json({ error: message }, { status });
  if (options.badRequest?.test(message)) return json({ error: message }, { status: 400 });
  if (/EEXIST|already exists/i.test(message)) return json({ error: 'File already exists' }, { status: 409 });
  if (/ENOENT|not found/i.test(message)) return json({ error: 'File not found' }, { status: 404 });
  if (/EACCES|EPERM/.test(message)) return json({ error: 'Access denied' }, { status: 403 });
  return json({ error: message }, { status: 500 });
}
