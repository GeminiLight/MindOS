/**
 * Web session tokens (HS256). The implementation is the shared core one, so a
 * session issued by the Next host is valid on the Product Server and back; the
 * async signatures are kept for existing callers.
 */
import { signWebSessionToken, verifyWebSessionToken } from '@geminilight/mindos/foundation';

export async function signJwt(payload: Record<string, unknown>, secret: string): Promise<string> {
  return signWebSessionToken(payload, secret);
}

export async function verifyJwt(token: string, secret: string): Promise<Record<string, unknown> | null> {
  return verifyWebSessionToken(token, secret);
}
