import {
  beginLongitudinalHelp,
  beginStudyCoaching,
  finishLongitudinalHelp,
  finishStudyCoaching,
  LearningError,
  readLongitudinal,
  readStudyAccess,
  readStudyReviewer,
  StudyAccessError,
  useLongitudinal,
  useStudyAccess,
  useStudyReviewer,
} from '../../knowledge.js';
import type { MindosServerResponse } from '../response.js';
import type { MindosRouteContext } from '../route-table.js';
import {
  learningFailure,
  noStore,
  readCookie,
  readStudyBody,
  serializeCookie,
  studyDeploymentBoundary,
} from './echo-http.js';
import { echoStudyModel } from './echo-host.js';

/**
 * Participant and reviewer endpoints (`/api/study/{participate,review}/[id]`,
 * `/api/study/longitudinal/[id]`, each with a `/session` exchange).
 *
 * Access model (identical on both hosts):
 * - The routes are `public` in the route table: they never accept the owner
 *   bearer or owner session, and carry no wildcard CORS. The Web proxy lets
 *   exactly these paths through without owner auth for the same reason.
 * - Only invitation ids of the issued shape are served
 *   (`study-<24 hex>` / `cohort-<24 hex>`); any other id is refused 401.
 * - Every request passes `studyDeploymentBoundary`: same origin, an owner token
 *   AND a Web password configured, HTTPS or this machine; otherwise 503.
 * - `POST …/session` exchanges a one-time invitation token (body `{ token }`,
 *   nothing else) for a path-scoped HttpOnly SameSite=strict cookie; the
 *   knowledge layer verifies the token (unknown, revoked, expired → 401). A
 *   rejected exchange also clears the cookie so a replaced invitation cannot
 *   leave the previous role identity active.
 * - Reads and writes take the identity only from that cookie.
 */

type Ctx = Pick<MindosRouteContext, 'request' | 'url' | 'headers' | 'services' | 'params' | 'signal'>;
type Role = 'participate' | 'review';

const STUDY_ID = /^study-[a-f0-9]{24}$/;
const COHORT_ID = /^cohort-[a-f0-9]{24}$/;

/** Headers the Web proxy adds to these paths; the participant page has no vault shell. */
const SCOPED_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
};

function scoped(response: MindosServerResponse, cookie?: string): MindosServerResponse {
  return {
    ...response,
    cors: false,
    headers: { ...(response.headers ?? {}), ...SCOPED_HEADERS, ...(cookie ? { 'Set-Cookie': cookie } : {}) },
  };
}

export const studyCookie = (id: string) => 'mindos-study-' + id.replace(/^study-/, '');
export const reviewerCookie = (id: string) => 'mindos-review-' + id.replace(/^study-/, '');
export const longitudinalCookie = (id: string) => 'mindos-long-' + id;

export function studyAccessFailure(error: unknown): MindosServerResponse {
  if (error instanceof StudyAccessError) return noStore({ code: 'unauthorized' }, 401);
  return learningFailure(error instanceof LearningError ? error : new Error('Study unavailable'));
}

const unauthorized = () => scoped(noStore({ code: 'unauthorized' }, 401));

/** Only issued invitation ids reach the knowledge layer; everything else fails closed. */
function admitted(ctx: Ctx, pattern: RegExp): MindosServerResponse | null {
  if (!pattern.test(ctx.params.id ?? '')) return unauthorized();
  const denied = studyDeploymentBoundary(ctx);
  return denied ? scoped(denied) : null;
}

async function exchangeToken(ctx: Ctx, read: (token: string) => unknown, cookieName: string, cookiePath: string, maxAge: number, idPattern: RegExp) {
  const id = ctx.params.id!;
  const secure = ctx.url.protocol === 'https:';
  try {
    const input = await readStudyBody(ctx.request);
    if (Object.keys(input).length !== 1 || typeof input.token !== 'string') throw new StudyAccessError();
    const view = read(input.token);
    return scoped(noStore({ view }), serializeCookie(cookieName, input.token, { path: cookiePath, maxAge, secure }));
  } catch (error) {
    // Rejecting a replacement invitation must not leave the prior role identity active.
    const clear = error instanceof StudyAccessError && idPattern.test(id)
      ? serializeCookie(cookieName, '', { path: cookiePath, maxAge: 0, secure })
      : undefined;
    return scoped(studyAccessFailure(error), clear);
  }
}

// ── participant / reviewer ───────────────────────────────────────────────

export async function handleStudySessionPost(ctx: Ctx, role: Role): Promise<MindosServerResponse> {
  const denied = admitted(ctx, STUDY_ID);
  if (denied) return denied;
  const id = ctx.params.id!;
  const read = role === 'participate' ? readStudyAccess : readStudyReviewer;
  return exchangeToken(
    ctx,
    (token) => read(ctx.services.mindRoot, id, token),
    (role === 'participate' ? studyCookie : reviewerCookie)(id),
    '/api/study/' + role + '/' + id,
    180 * 86400,
    STUDY_ID,
  );
}

export function handleStudyParticipantGet(ctx: Ctx): MindosServerResponse {
  const denied = admitted(ctx, STUDY_ID);
  if (denied) return denied;
  try {
    const id = ctx.params.id!;
    return scoped(noStore({ view: readStudyAccess(ctx.services.mindRoot, id, readCookie(ctx.headers, studyCookie(id))) }));
  } catch (error) {
    return scoped(studyAccessFailure(error));
  }
}

export async function handleStudyParticipantPatch(ctx: Ctx): Promise<MindosServerResponse> {
  const denied = admitted(ctx, STUDY_ID);
  if (denied) return denied;
  try {
    const root = ctx.services.mindRoot;
    const id = ctx.params.id!;
    const token = readCookie(ctx.headers, studyCookie(id));
    const command = await readStudyBody(ctx.request);
    const current = readStudyAccess(root, id, token);
    if (current.kind === 'participant' && current.participant.nextPhase === 'coaching' && !current.participant.coachingAvailable
      && command.version === current.participant.version && ['open', 'answer', 'skip'].includes(String(command.action))) {
      return scoped(noStore({ code: 'unavailable' }, 503));
    }
    if (command.action === 'help') {
      const { action: _action, ...input } = command;
      const run = beginStudyCoaching(root, id, token, input);
      if (run.execute && run.request) {
        finishStudyCoaching(root, id, run.runId, await echoStudyModel(ctx.services).executeStudyCoaching(run.request, ctx.signal));
      }
      return scoped(noStore({ view: readStudyAccess(root, id, token) }));
    }
    return scoped(noStore({ view: useStudyAccess(root, id, token, command) }));
  } catch (error) {
    return scoped(studyAccessFailure(error));
  }
}

export function handleStudyReviewerGet(ctx: Ctx): MindosServerResponse {
  const denied = admitted(ctx, STUDY_ID);
  if (denied) return denied;
  try {
    const id = ctx.params.id!;
    return scoped(noStore({ view: readStudyReviewer(ctx.services.mindRoot, id, readCookie(ctx.headers, reviewerCookie(id))) }));
  } catch (error) {
    return scoped(studyAccessFailure(error));
  }
}

export async function handleStudyReviewerPatch(ctx: Ctx): Promise<MindosServerResponse> {
  const denied = admitted(ctx, STUDY_ID);
  if (denied) return denied;
  try {
    const root = ctx.services.mindRoot;
    const id = ctx.params.id!;
    const token = readCookie(ctx.headers, reviewerCookie(id));
    // Authenticate before reading the body so an anonymous caller learns nothing from validation errors.
    readStudyReviewer(root, id, token);
    return scoped(noStore({ view: useStudyReviewer(root, id, token, await readStudyBody(ctx.request)) }));
  } catch (error) {
    return scoped(studyAccessFailure(error));
  }
}

// ── longitudinal participant ─────────────────────────────────────────────

export async function handleStudyLongitudinalSessionPost(ctx: Ctx): Promise<MindosServerResponse> {
  const denied = admitted(ctx, COHORT_ID);
  if (denied) return denied;
  const id = ctx.params.id!;
  return exchangeToken(
    ctx,
    (token) => readLongitudinal(ctx.services.mindRoot, id, token),
    longitudinalCookie(id),
    '/api/study/longitudinal/' + id,
    90 * 86400,
    COHORT_ID,
  );
}

export function handleStudyLongitudinalGet(ctx: Ctx): MindosServerResponse {
  const denied = admitted(ctx, COHORT_ID);
  if (denied) return denied;
  try {
    const id = ctx.params.id!;
    return scoped(noStore({ view: readLongitudinal(ctx.services.mindRoot, id, readCookie(ctx.headers, longitudinalCookie(id))) }));
  } catch (error) {
    return scoped(studyAccessFailure(error));
  }
}

export async function handleStudyLongitudinalPatch(ctx: Ctx): Promise<MindosServerResponse> {
  const denied = admitted(ctx, COHORT_ID);
  if (denied) return denied;
  try {
    const root = ctx.services.mindRoot;
    const id = ctx.params.id!;
    const token = readCookie(ctx.headers, longitudinalCookie(id));
    const input = await readStudyBody(ctx.request);
    if (input.action === 'help') {
      const { action: _action, ...command } = input;
      const run = beginLongitudinalHelp(root, id, token, command);
      if (run.execute && run.request) {
        finishLongitudinalHelp(root, id, run.runId, await echoStudyModel(ctx.services).executeMethodComparison(run.request, ctx.signal));
      }
      return scoped(noStore({ view: readLongitudinal(root, id, token) }));
    }
    return scoped(noStore({ view: useLongitudinal(root, id, token, input) }));
  } catch (error) {
    return scoped(studyAccessFailure(error));
  }
}
