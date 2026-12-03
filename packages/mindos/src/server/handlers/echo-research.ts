import {
  adminLongitudinal,
  createLongitudinal,
  createStudy,
  exportLongitudinalBundle,
  exportLongitudinalReviewKey,
  exportLongitudinalReviewPacket,
  exportStudyData,
  exportStudyForReview,
  freezeStudy,
  getStudy,
  getStudyProgress,
  getStudyReadiness,
  issueLongitudinalAccess,
  issueStudyInvitation,
  issueStudyReviewer,
  LearningError,
  listLongitudinal,
  listStudies,
  listStudyInvitations,
  listStudyReviewers,
  reviewLongitudinalMethod,
  revokeStudyInvitation,
  revokeStudyReviewer,
  updateStudyDraft,
} from '../../knowledge.js';
import type { MindosServerResponse } from '../response.js';
import type { MindosRouteContext } from '../route-table.js';
import { learningFailure, noStore, ownerBoundary, readStudyBody, studyDeploymentBoundary } from './echo-http.js';
import { echoStudyModel } from './echo-host.js';

/**
 * Owner research surfaces: studies, their invitations / reviewer grants and
 * data export, and the longitudinal cohort admin. All are owner-session only
 * (`ownerBoundary`); invitation and reviewer management additionally require a
 * deployment participants can reach (`studyDeploymentBoundary`). Exports carry
 * exactly what the knowledge layer's export contract returns.
 */

type Ctx = Pick<MindosRouteContext, 'request' | 'url' | 'query' | 'headers' | 'services'>;

function studyProject(root: string, id: string) {
  const study = getStudy(root, id);
  if (!study) throw new LearningError('not-found', 'Study not found.');
  return { study, ...getStudyReadiness(root, id), ...(study.status === 'frozen' ? { progress: getStudyProgress(root, id) } : {}) };
}

const ownerAndDeployment = (ctx: Ctx) => ownerBoundary(ctx) ?? studyDeploymentBoundary(ctx);
const onlyIdQuery = (query: URLSearchParams) => [...query.keys()].every((key) => key === 'id');

// ── /api/echo/research ───────────────────────────────────────────────────

export function handleEchoResearchGet(ctx: Ctx): MindosServerResponse {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const { query, services } = ctx;
    if (!onlyIdQuery(query)) throw new LearningError('invalid', 'Unknown study operation.');
    return noStore(query.has('id') ? studyProject(services.mindRoot, query.get('id')!) : listStudies(services.mindRoot));
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoResearchPost(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const study = createStudy(ctx.services.mindRoot, await readStudyBody(ctx.request));
    return noStore(studyProject(ctx.services.mindRoot, study.id));
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoResearchPatch(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const root = ctx.services.mindRoot;
    const { id, action, ...command } = await readStudyBody(ctx.request);
    if (typeof id !== 'string') throw new LearningError('invalid', 'Choose a study.');
    if (action === 'save') updateStudyDraft(root, id, command);
    else if (action === 'freeze') freezeStudy(root, id, command);
    else throw new LearningError('invalid', 'Unknown study operation.');
    return noStore(studyProject(root, id));
  } catch (error) {
    return learningFailure(error);
  }
}

export function handleEchoResearchExportGet(ctx: Ctx): MindosServerResponse {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const id = ctx.query.get('id') ?? '';
    if (!/^study-[a-f0-9]{24}$/.test(id) || !onlyIdQuery(ctx.query)) throw new LearningError('invalid', 'Choose a study to download.');
    return noStore(exportStudyData(ctx.services.mindRoot, id), 200, {
      'Content-Disposition': `attachment; filename="${id}.json"`,
      'X-Content-Type-Options': 'nosniff',
    });
  } catch (error) {
    return learningFailure(error);
  }
}

// ── /api/echo/research/invitations ───────────────────────────────────────

export function handleEchoResearchInvitationsGet(ctx: Ctx): MindosServerResponse {
  try {
    const denied = ownerAndDeployment(ctx);
    if (denied) return denied;
    if (!onlyIdQuery(ctx.query)) throw new LearningError('invalid', 'Choose a study.');
    const root = ctx.services.mindRoot;
    const id = ctx.query.get('id') ?? '';
    const invitations = listStudyInvitations(root, id);
    return noStore({ invitations, execution: echoStudyModel(ctx.services).studyExecutionReadiness(getStudy(root, id)!.protocol) });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoResearchInvitationsPost(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerAndDeployment(ctx);
    if (denied) return denied;
    const root = ctx.services.mindRoot;
    const { id, ...input } = await readStudyBody(ctx.request);
    if (typeof id !== 'string') throw new LearningError('invalid', 'Choose a study.');
    const study = getStudy(root, id);
    if (study && echoStudyModel(ctx.services).studyExecutionReadiness(study.protocol).some((condition) => !condition.configured)) {
      return noStore({ code: 'configuration' }, 503);
    }
    return noStore({ invitation: issueStudyInvitation(root, id, input) });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoResearchInvitationsPatch(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerAndDeployment(ctx);
    if (denied) return denied;
    const { id, ...input } = await readStudyBody(ctx.request);
    if (typeof id !== 'string') throw new LearningError('invalid', 'Choose a study.');
    return noStore({ invitations: revokeStudyInvitation(ctx.services.mindRoot, id, input) });
  } catch (error) {
    return learningFailure(error);
  }
}

// ── /api/echo/research/reviewers ─────────────────────────────────────────

export function handleEchoResearchReviewersGet(ctx: Ctx): MindosServerResponse {
  try {
    const denied = ownerAndDeployment(ctx);
    if (denied) return denied;
    if (!onlyIdQuery(ctx.query)) throw new LearningError('invalid', 'Choose a study.');
    const root = ctx.services.mindRoot;
    const id = ctx.query.get('id') ?? '';
    return noStore({ invitations: listStudyReviewers(root, id), availableCount: exportStudyForReview(root, id).items.length });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoResearchReviewersPost(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerAndDeployment(ctx);
    if (denied) return denied;
    const { id, ...input } = await readStudyBody(ctx.request);
    if (typeof id !== 'string') throw new LearningError('invalid', 'Choose a study.');
    return noStore({ invitation: issueStudyReviewer(ctx.services.mindRoot, id, input) });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoResearchReviewersPatch(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerAndDeployment(ctx);
    if (denied) return denied;
    const { id, ...input } = await readStudyBody(ctx.request);
    if (typeof id !== 'string') throw new LearningError('invalid', 'Choose a study.');
    return noStore({ invitations: revokeStudyReviewer(ctx.services.mindRoot, id, input) });
  } catch (error) {
    return learningFailure(error);
  }
}

// ── /api/echo/longitudinal (owner admin) ─────────────────────────────────

const LONGITUDINAL_QUERY = new Set(['id', 'packet']);

export function handleEchoLongitudinalGet(ctx: Ctx): MindosServerResponse {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const { query, services } = ctx;
    const root = services.mindRoot;
    if ([...query.keys()].some((key) => !LONGITUDINAL_QUERY.has(key))) return noStore({ code: 'invalid' }, 400);
    const id = query.get('id');
    const packet = query.get('packet');
    if (packet && !id) return noStore({ code: 'invalid' }, 400);
    if (packet === 'bundle') return noStore(exportLongitudinalBundle(root, id!));
    if (packet === 'review') return noStore(exportLongitudinalReviewPacket(root, id!));
    if (packet === 'key') return noStore(exportLongitudinalReviewKey(root, id!));
    if (packet) return noStore({ code: 'invalid' }, 400);
    const accessReady = !studyDeploymentBoundary(ctx);
    return noStore(id
      ? { ...adminLongitudinal(root, id), accessReady }
      : { ...listLongitudinal(root), runtime: echoStudyModel(services).currentComparisonRuntime(), accessReady });
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoLongitudinalPost(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const input = await readStudyBody(ctx.request);
    const runtime = echoStudyModel(ctx.services).currentComparisonRuntime();
    if (!runtime) return noStore({ code: 'configuration' }, 409);
    const protocol = input.protocol as Record<string, unknown> | undefined;
    if (!protocol || JSON.stringify(protocol.runtime) !== JSON.stringify(runtime)) return noStore({ code: 'conflict' }, 409);
    return noStore(createLongitudinal(ctx.services.mindRoot, input));
  } catch (error) {
    return learningFailure(error);
  }
}

export async function handleEchoLongitudinalPatch(ctx: Ctx): Promise<MindosServerResponse> {
  try {
    const denied = ownerBoundary(ctx);
    if (denied) return denied;
    const root = ctx.services.mindRoot;
    const { id, action, ...input } = await readStudyBody(ctx.request);
    if (typeof id !== 'string') return noStore({ code: 'invalid' }, 400);
    if (action === 'invite') {
      const unavailable = studyDeploymentBoundary(ctx);
      if (unavailable) return unavailable;
      return noStore(issueLongitudinalAccess(root, id, input));
    }
    if (action === 'review') {
      reviewLongitudinalMethod(root, id, input);
      return noStore({ ...adminLongitudinal(root, id), accessReady: !studyDeploymentBoundary(ctx) });
    }
    return noStore({ code: 'invalid' }, 400);
  } catch (error) {
    return learningFailure(error);
  }
}
