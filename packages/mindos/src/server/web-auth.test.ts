import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMindosApp } from './app.js';
import { createDefaultMindosHttpServices } from './services.js';
import { resetWebLoginRateLimiterForTests } from './handlers/auth.js';
import { signWebSessionToken } from '../foundation/security/web-session.js';

const roots: string[] = [];
afterEach(() => { resetWebLoginRateLimiterForTests(); roots.splice(0).forEach(r => rmSync(r, { recursive: true, force: true })); });

function server(settings: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), 'mindos-web-auth-'));
  roots.push(root);
  const staticRoot = join(root, 'static-web');
  mkdirSync(join(staticRoot, 'login'), { recursive: true });
  mkdirSync(join(staticRoot, '_next', 'static'), { recursive: true });
  writeFileSync(join(staticRoot, 'index.html'), '<html>HOME</html>');
  writeFileSync(join(staticRoot, 'login', 'index.html'), '<html>LOGIN</html>');
  writeFileSync(join(staticRoot, '_next', 'static', 'app.js'), 'js');
  const services = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => ({ mindRoot: root, ...settings }) });
  services.staticRoot = staticRoot;
  return createMindosApp({ services, auth: 'contract', staticFallback: true });
}

const login = (app: ReturnType<typeof server>, password: unknown, headers: Record<string, string> = {}) =>
  app.fetch(new Request('http://localhost/api/auth', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ password }) }));
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0]!;

describe('Product Server with a web password', () => {
  it('logs in with the right password and then serves the API and the pages on the session cookie', async () => {
    const app = server({ webPassword: 'pw' });
    expect((await app.fetch(new Request('http://localhost/api/files'))).status).toBe(401);

    const res = await login(app, 'pw');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/^mindos-session=[^;]+; HttpOnly; SameSite=Lax; Max-Age=604800; Path=\//);
    expect(setCookie).not.toContain('Secure');

    const cookie = cookieOf(res);
    expect((await app.fetch(new Request('http://localhost/api/files', { headers: { cookie } }))).status).toBe(200);
    const page = await app.fetch(new Request('http://localhost/', { headers: { cookie } }));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('HOME');
  });

  it('rejects a wrong password, then locks the client out with Retry-After', async () => {
    const app = server({ webPassword: 'pw' });
    expect((await login(app, 'nope')).status).toBe(401);
    expect((await login(app, 42)).status).toBe(401);
    for (let i = 0; i < 3; i += 1) await login(app, 'nope');
    const locked = await login(app, 'pw');
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('answers 401 when no password is set and 400 for a non-JSON body', async () => {
    expect((await login(server({}), 'anything')).status).toBe(401);
    const bad = await server({ webPassword: 'pw' }).fetch(new Request('http://localhost/api/auth', { method: 'POST', body: 'not json', headers: { 'content-type': 'application/json' } }));
    expect(bad.status).toBe(400);
  });

  it('refuses expired, forged and foreign-secret cookies', async () => {
    const app = server({ webPassword: 'pw' });
    const expired = signWebSessionToken({ sub: 'user', exp: Math.floor(Date.now() / 1000) - 5 }, 'pw');
    const foreign = signWebSessionToken({ sub: 'user', exp: Math.floor(Date.now() / 1000) + 60 }, 'other');
    for (const value of [expired, foreign, 'forged.token.value']) {
      expect((await app.fetch(new Request('http://localhost/api/files', { headers: { cookie: `mindos-session=${value}` } }))).status).toBe(401);
    }
  });

  it('honours a stable webSessionSecret, so a session survives a password-preserving restart', async () => {
    const app = server({ webPassword: 'pw', webSessionSecret: 'stable-secret' });
    const token = signWebSessionToken({ sub: 'user', exp: Math.floor(Date.now() / 1000) + 60 }, 'stable-secret');
    expect((await app.fetch(new Request('http://localhost/api/files', { headers: { cookie: `mindos-session=${token}` } }))).status).toBe(200);
  });

  it('sends a signed-out page visit to /login with the page to return to, and marks an expired session', async () => {
    const app = server({ webPassword: 'pw' });
    const anon = await app.fetch(new Request('http://localhost/wiki/notes?q=1'));
    expect(anon.status).toBe(302);
    expect(anon.headers.get('location')).toBe('/login?redirect=%2Fwiki%2Fnotes%3Fq%3D1');
    const expired = await app.fetch(new Request('http://localhost/', { headers: { cookie: 'mindos-session=old.dead.token' } }));
    expect(expired.headers.get('location')).toBe('/login?reason=expired');
    const loginPage = await app.fetch(new Request('http://localhost/login'));
    expect(loginPage.status).toBe(200);
    expect(await loginPage.text()).toContain('LOGIN');
    expect((await app.fetch(new Request('http://localhost/_next/static/app.js'))).status).toBe(200);
  });

  it('logs out by clearing the cookie', async () => {
    const res = await server({ webPassword: 'pw' }).fetch(new Request('http://localhost/api/auth', { method: 'DELETE' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBe('mindos-session=; HttpOnly; SameSite=Lax; Max-Age=0; Path=/');
  });

  it('echoes an allowed cross-origin caller with credentials, and uses SameSite=None over HTTPS', async () => {
    const app = server({ webPassword: 'pw' });
    const res = await login(app, 'pw', { origin: 'http://192.168.1.5:4567', 'x-forwarded-proto': 'https' });
    expect(res.headers.get('access-control-allow-origin')).toBe('http://192.168.1.5:4567');
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
    expect(res.headers.get('set-cookie')).toMatch(/SameSite=None; Max-Age=604800; Path=\/; Secure$/);
    const foreign = await login(server({ webPassword: 'pw' }), 'pw', { origin: 'https://evil.example' });
    // Never credentials for a foreign origin: the browser then neither sends nor stores the session cookie.
    expect(foreign.headers.get('access-control-allow-credentials')).toBeNull();
    expect(foreign.headers.get('access-control-allow-origin')).not.toBe('https://evil.example');
  });

  it('still accepts the bearer token for API clients when both a token and a password exist', async () => {
    const app = server({ webPassword: 'pw', authToken: 'tok' });
    expect((await app.fetch(new Request('http://localhost/api/files', { headers: { authorization: 'Bearer tok' } }))).status).toBe(200);
    expect((await app.fetch(new Request('http://localhost/api/files', { headers: { authorization: 'Bearer bad' } }))).status).toBe(401);
  });
});

describe('Product Server without a web password', () => {
  it('serves pages and leaves the open-mode API open, as before', async () => {
    const app = server({});
    expect((await app.fetch(new Request('http://localhost/'))).status).toBe(200);
    expect((await app.fetch(new Request('http://localhost/api/files'))).status).toBe(200);
  });
});
