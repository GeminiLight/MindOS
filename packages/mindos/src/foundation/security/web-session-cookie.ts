/**
 * The Web login session cookie contract, shared by every host (the Next proxy,
 * the Product Server) and the login page. No imports: safe in a client bundle.
 */
export const WEB_SESSION_COOKIE_NAME = 'mindos-session';
export const WEB_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days

/** A stable configured secret keeps sessions valid across restarts; otherwise the password signs them. */
export function resolveWebSessionSecret(webPassword: string, webSessionSecret?: string): string {
  const stableSecret = webSessionSecret?.trim();
  return stableSecret || webPassword;
}
