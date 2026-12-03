import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLongitudinal,
  createStudy,
  enrollStudy,
  updateStudyParticipant,
  exportStudyData,
  freezeStudy,
  issueLongitudinalAccess,
  issueStudyInvitation,
  issueStudyReviewer,
  revokeStudyInvitation,
} from '../../knowledge.js';
import { createMindosApp } from '../app.js';
import type { MindosRuntimeSettings } from '../runtime.js';
import { createDefaultMindosHttpServices } from '../services.js';

/**
 * Participant / reviewer / longitudinal access on the Product Server, in the
 * standalone `contract` auth mode: these routes are public in the table and
 * authenticate their own scoped invitation cookies; owner research routes need
 * the owner bearer AND the owner browser session once a Web password exists.
 */

const OWNER_TOKEN = 'owner-token';
const SECRET = 'session-secret';
const cleanups: Array<() => void> = [];
let root: string;
let settings: MindosRuntimeSettings;

beforeEach(() => {
  vi.stubEnv('AUTH_TOKEN', '');
  vi.stubEnv('MINDOS_AUTH_TOKEN', '');
  vi.stubEnv('WEB_PASSWORD', '');
  vi.stubEnv('WEB_SESSION_SECRET', '');
  root = mkdtempSync(join(tmpdir(), 'mindos-study-routes-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  settings = { mindRoot: root, authToken: OWNER_TOKEN, webPassword: 'owner-password', webSessionSecret: SECRET } as MindosRuntimeSettings;
});
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  vi.unstubAllEnvs();
});

function server() {
  const services = createDefaultMindosHttpServices({ homeDir: root, readSettings: () => settings });
  cleanups.push(() => services.dispose?.());
  return createMindosApp({ services, auth: 'contract', staticFallback: false });
}

function call(app: ReturnType<typeof server>, path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string>; origin?: string } = {}) {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.cookie) headers.Cookie = init.cookie;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return app.fetch(new Request((init.origin ?? 'http://localhost') + path, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  }));
}

const b64 = (value: string | Buffer) => Buffer.from(value).toString('base64url');
function ownerSession(secret = SECRET, expiresIn = 3600): string {
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expiresIn }));
  return `mindos-session=${header}.${payload}.${b64(createHmac('sha256', secret).update(`${header}.${payload}`).digest())}`;
}

function frozenStudy(key = 'study') {
  const draft = createStudy(root, { requestId: key, protocol: {
    title: 'Synthetic study', hypothesis: 'PRIVATE HYPOTHESIS', consent: 'Synthetic consent', withdrawal: 'Stop or erase.', locale: 'en', capacity: 4, delayDays: 1,
    conditions: ['a', 'b'].map((id) => ({ id, label: id, instructions: 'PRIVATE CONDITION', expectedRuntime: { provider: 'fixture', model: 'fixture', context: 'PRIVATE CONTEXT', tools: [] } })),
    tasks: ['baseline', 'coaching', 'transfer', 'delayed'].map((phase) => ({ phase, prompt: phase + ' PROMPT', reference: 'SECRET SCORING KEY', budgetSeconds: 60 })),
    rubric: [{ id: 'reasoning', label: 'Reasoning', description: 'PRIVATE RUBRIC', maxScore: 3 }],
  } });
  return freezeStudy(root, draft.id, { version: draft.version, confirmed: true, reviewedBy: 'owner', reviewNote: 'QA' });
}

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
function invite(study: ReturnType<typeof frozenStudy>, requestId = 'invite', expiresAt = inDays(1)) {
  return issueStudyInvitation(root, study.id, { requestId, protocolHash: study.protocolHash, expiresAt });
}

describe('participant session exchange on the Product Server', () => {
  it('trades a valid invitation for a path-scoped HttpOnly cookie without owner credentials or CORS', async () => {
    const app = server();
    const study = frozenStudy();
    const invitation = invite(study);
    const base = `/api/study/participate/${study.id}`;

    const exchanged = await call(app, `${base}/session`, { method: 'POST', body: { token: invitation.token } });
    expect(exchanged.status).toBe(200);
    const setCookie = exchanged.headers.get('set-cookie')!;
    expect(setCookie).toMatch(new RegExp(`^mindos-study-${study.id.slice('study-'.length)}=`));
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=strict');
    expect(setCookie).toContain(`Path=${base}`);
    expect(setCookie).not.toContain('Secure');
    expect(exchanged.headers.get('access-control-allow-origin')).toBeNull();
    expect(exchanged.headers.get('cache-control')).toBe('no-store');
    expect(exchanged.headers.get('x-frame-options')).toBe('DENY');
    expect(exchanged.headers.get('referrer-policy')).toBe('no-referrer');
    expect(JSON.stringify(await exchanged.json())).not.toMatch(/PRIVATE|SECRET|PROMPT/);

    const view = await call(app, base, { cookie: setCookie.split(';')[0] });
    expect(view.status).toBe(200);
    expect((await view.json()).view.kind).toBe('consent');
  });

  it('refuses wrong and revoked invitation tokens with 401 and clears the scoped cookie', async () => {
    const app = server();
    const study = frozenStudy();
    const base = `/api/study/participate/${study.id}`;
    const revoked = invite(study, 'revoked');
    revokeStudyInvitation(root, study.id, { invitationId: revoked.id });
    for (const token of ['x'.repeat(43), revoked.token]) {
      const response = await call(app, `${base}/session`, { method: 'POST', body: { token } });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ code: 'unauthorized' });
      expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    }
    // A revoked token presented as the session cookie is just as dead.
    expect((await call(app, base, { cookie: `mindos-study-${study.id.slice('study-'.length)}=${revoked.token}` })).status).toBe(401);
  });

  it('answers an expired participant invitation with the expired view only, never study materials', async () => {
    const app = server();
    const study = frozenStudy();
    const invitation = invite(study);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.now() + 2 * 86_400_000));
    try {
      const response = await call(app, `/api/study/participate/${study.id}/session`, { method: 'POST', body: { token: invitation.token } });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.view.kind).toBe('expired');
      expect(JSON.stringify(body)).not.toMatch(/PRIVATE|SECRET|PROMPT/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never accepts the owner bearer or owner session as participant identity', async () => {
    const app = server();
    const study = frozenStudy();
    const base = `/api/study/participate/${study.id}`;
    expect((await call(app, base)).status).toBe(401);
    expect((await call(app, base, { headers: { Authorization: `Bearer ${OWNER_TOKEN}` } })).status).toBe(401);
    expect((await call(app, base, { cookie: ownerSession() })).status).toBe(401);
    expect((await call(app, `${base}/session`, { method: 'POST', body: { token: OWNER_TOKEN } })).status).toBe(401);
  });

  it('fails closed for unknown id shapes, extra fields, foreign origins and unprotected deployments', async () => {
    const app = server();
    const study = frozenStudy();
    const invitation = invite(study);
    for (const id of ['study-123', '..%2Fescape', 'cohort-0123456789abcdef01234567']) {
      expect((await call(app, `/api/study/participate/${id}/session`, { method: 'POST', body: { token: invitation.token } })).status, id).toBe(401);
    }
    expect((await call(app, `/api/study/participate/${study.id}/session`, { method: 'POST', body: { token: invitation.token, role: 'researcher' } })).status).toBe(401);
    expect((await call(app, `/api/study/participate/${study.id}/session`, {
      method: 'POST', body: { token: invitation.token }, headers: { Origin: 'https://elsewhere.example' },
    })).status).toBe(403);
    // Plain HTTP from another host is not a deployment participants may use.
    expect((await call(app, `/api/study/participate/${study.id}/session`, {
      method: 'POST', body: { token: invitation.token }, origin: 'http://study.example',
    })).status).toBe(503);
    // Without an owner token and Web password the participant surface does not exist.
    settings = { mindRoot: root } as MindosRuntimeSettings;
    expect((await call(app, `/api/study/participate/${study.id}/session`, { method: 'POST', body: { token: invitation.token } })).status).toBe(503);
  });

  it('keeps reviewer and participant credentials separate and refuses expired reviewer grants', async () => {
    const app = server();
    const study = frozenStudy();
    const participant = invite(study);
    let enrolled = enrollStudy(root, study.id, { enrollmentKey: 'one', protocolHash: study.protocolHash, consentAccepted: true });
    for (const input of [{ action: 'open' }, { action: 'answer', answer: 'Synthetic reasoning', confidence: 70, assistance: 'none', familiar: false }]) {
      enrolled = updateStudyParticipant(root, study.id, enrolled.id, { ...input, version: enrolled.version });
    }
    const grant = issueStudyReviewer(root, study.id, { requestId: 'reviewer', label: 'note', protocolHash: study.protocolHash, expiresAt: inDays(1) });
    const review = `/api/study/review/${study.id}`;
    expect((await call(app, `${review}/session`, { method: 'POST', body: { token: participant.token } })).status).toBe(401);
    expect((await call(app, `/api/study/participate/${study.id}/session`, { method: 'POST', body: { token: grant.token } })).status).toBe(401);
    const exchanged = await call(app, `${review}/session`, { method: 'POST', body: { token: grant.token } });
    expect(exchanged.status).toBe(200);
    expect(exchanged.headers.get('set-cookie')).toContain(`Path=${review}`);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.now() + 2 * 86_400_000));
    try {
      expect((await call(app, review, { cookie: exchanged.headers.get('set-cookie')!.split(';')[0] })).status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
  });

  it('serves longitudinal cohorts only through their own invitation cookie', async () => {
    const app = server();
    const cohort = createLongitudinal(root, { requestId: 'cohort', protocol: {
      title: 'QA longitudinal', consent: 'Synthetic consent', withdrawal: 'Withdraw and erase', hypothesis: 'H', reviewedBy: 'qa', reviewNote: 'QA review',
      capacity: 2, delayHours: 0, baselineMethod: 'Check evidence',
      runtime: { adapter: 'isolated-chat-v1', provider: 'openai', model: 'k3', endpoint: 'https://example.test/v1/chat/completions', temperature: 1, maxOutputTokens: 1024, tools: [] },
      rounds: [0, 1].map((i) => ({ before: 'Independent ' + i, coaching: 'Practice ' + i, after: 'Transfer ' + i, reference: 'SECRET RUBRIC ' + i, updateAllowed: i === 0 })),
      rubric: 'Quality and limitations',
    } }) as { id: string };
    const access = issueLongitudinalAccess(root, cohort.id, { requestId: 'invite' }) as { token: string };
    const base = `/api/study/longitudinal/${cohort.id}`;
    const wrong = await call(app, `${base}/session`, { method: 'POST', body: { token: 'x'.repeat(43) } });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('set-cookie')).toContain('Max-Age=0');
    const exchanged = await call(app, `${base}/session`, { method: 'POST', body: { token: access.token } });
    expect(exchanged.status).toBe(200);
    expect(exchanged.headers.get('set-cookie')).toContain(`Path=${base}`);
    expect((await call(app, base)).status).toBe(401);
    expect((await call(app, base, { cookie: `mindos-long-${cohort.id}=${access.token}` })).status).toBe(200);
  });
});

describe('owner research routes on the Product Server', () => {
  it('needs a valid owner browser session; the shared Agent bearer alone never reads research data', async () => {
    const app = server();
    const study = frozenStudy();
    const bearer = { Authorization: `Bearer ${OWNER_TOKEN}` };
    const exportPath = `/api/echo/research/export?id=${study.id}`;
    expect((await call(app, exportPath)).status).toBe(401);
    expect((await call(app, exportPath, { headers: bearer })).status).toBe(401);
    // The owner login cookie passes the contract gate on its own (core Web login).
    expect((await call(app, exportPath, { cookie: ownerSession() })).status).toBe(200);
    for (const cookie of [ownerSession(SECRET, -60), ownerSession('other-secret'), 'mindos-session=forged']) {
      expect((await call(app, exportPath, { headers: bearer, cookie })).status).toBe(401);
    }
    const exported = await call(app, exportPath, { headers: bearer, cookie: ownerSession() });
    expect(exported.status).toBe(200);
    expect(exported.headers.get('content-disposition')).toBe(`attachment; filename="${study.id}.json"`);
    expect(exported.headers.get('x-content-type-options')).toBe('nosniff');
    // Exactly the knowledge export contract: nothing added on the way out.
    expect(await exported.json()).toEqual(JSON.parse(JSON.stringify(exportStudyData(root, study.id))));
  });

  it('lists invitations to the owner without their secrets', async () => {
    const app = server();
    const study = frozenStudy();
    const invitation = invite(study);
    const listed = await call(app, `/api/echo/research/invitations?id=${study.id}`, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` }, cookie: ownerSession(),
    });
    expect(listed.status).toBe(200);
    expect(JSON.stringify(await listed.json())).not.toContain(invitation.token);
  });
});
