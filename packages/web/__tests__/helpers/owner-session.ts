import { signJwt } from '@/lib/jwt';

/** A real owner login cookie (`mindos-session`), signed like the login route signs it. */
export async function ownerSessionCookie(secret: string, expiresInSeconds = 3600): Promise<string> {
  return 'mindos-session=' + await signJwt({ exp: Math.floor(Date.now() / 1000) + expiresInSeconds }, secret);
}
