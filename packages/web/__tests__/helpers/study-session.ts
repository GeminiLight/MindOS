import { NextRequest } from 'next/server';

type SessionRoute = (request: NextRequest) => Promise<Response>;

/**
 * These suites build every request against `/api/study/<role>/<id>` and used to
 * call the session route's handler directly. Delegated routes dispatch by URL,
 * so the exchange is re-addressed to its real `/session` path.
 */
export function sessionExchange(handler: SessionRoute, role: 'participate' | 'review' | 'longitudinal') {
  return async (request: NextRequest, _context?: unknown): Promise<Response> => {
    const url = new URL(request.url);
    const id = url.pathname.split('/').filter(Boolean).pop()!;
    return handler(new NextRequest(`${url.origin}/api/study/${role}/${id}/session`, {
      method: 'POST',
      headers: request.headers,
      body: await request.text(),
    }));
  };
}
