import fs from 'node:fs';
import path from 'node:path';
import {
  defaultSessionContextSelection,
  defaultSessionWorkDir,
  getEffectiveSessionContextSelection,
  getEffectiveSessionWorkDir,
  getRuntimeBindingCwd,
  normalizeSessionContextSelectionForClient,
  normalizeSessionWorkDirForClient,
  type MindosNormalizedContextAssistantRef,
  type MindosNormalizedSessionContextSelection,
  type MindosNormalizedSessionWorkDir,
  type MindosSessionContextHost,
} from '../agent/turn/session-context.js';
import { handleAgentSessionsGet, type MindosChatSession } from './handlers/agent-sessions.js';
import { isMindosBuiltinAssistantId, listLocalAssistants } from './handlers/assistants.js';

/**
 * Session WorkDir / Space / Assistant resolution for one agent turn (moved
 * from packages/web/lib/session-context-server.ts so the Web host and the
 * Product Server apply the same rules — spec-product-server-route-parity F).
 *
 * The requested WorkDir must be an existing directory under an allowed root
 * (mind root, project root, the user's home, a prior runtime binding or run
 * cwd, configured roots, `MINDOS_ALLOWED_WORKDIRS`) and stays locked once the
 * session has history. Selected Spaces must be real directories inside the
 * mind root and selected Assistants must exist; bad ones become issues, not
 * errors. Hosts inject `homeDir` (no `os.homedir()` here).
 */

type SessionWorkDir = MindosNormalizedSessionWorkDir;
type SessionContextSelection = MindosNormalizedSessionContextSelection;
type ContextSpaceRef = SessionContextSelection['spaces'][number];
type Env = NodeJS.ProcessEnv | Record<string, string | undefined>;

/** The prior-session fields the resolver reads; a Web `ChatSession` is one. */
export type SessionContextPriorSession = MindosSessionContextHost;

export type ResolvedSessionWorkDir = {
  path: string;
  label: string;
  source: SessionWorkDir['source'];
};

export type ResolvedContextSpace = {
  path: string;
  label: string;
};

export type ResolvedContextAssistant = {
  id: string;
  name: string;
  kind: MindosNormalizedContextAssistantRef['kind'];
};

export type SessionContextIssue = {
  code:
    | 'workdir_missing'
    | 'workdir_not_directory'
    | 'workdir_outside_allowed_roots'
    | 'workdir_relative_path'
    | 'workdir_changed_after_history'
    | 'runtime_cwd_locked'
    | 'runtime_resume_untrusted'
    | 'space_missing'
    | 'space_outside_mind_root'
    | 'assistant_missing'
    | 'assistant_unavailable';
  severity: 'info' | 'warning' | 'error';
  message: string;
  target?: string;
};

export type SessionContextResolution = {
  requestedWorkDir: SessionWorkDir;
  requestedSelection: SessionContextSelection;
  resolvedWorkDir: ResolvedSessionWorkDir;
  resolvedSelection: {
    version: 1;
    spaces: ResolvedContextSpace[];
    assistants: ResolvedContextAssistant[];
  };
  issues: SessionContextIssue[];
};

export class SessionContextResolutionError extends Error {
  readonly code: SessionContextIssue['code'];
  readonly issues: SessionContextIssue[];

  constructor(issue: SessionContextIssue) {
    super(issue.message);
    this.name = 'SessionContextResolutionError';
    this.code = issue.code;
    this.issues = [issue];
  }
}

export type PriorRunSummary = {
  cwd?: string;
  externalSessionId?: string;
  archiveSessionId?: string;
};

export type ResolveSessionContextInput = {
  requestedWorkDir: unknown;
  requestedSelection: unknown;
  mindRoot: string;
  projectRoot: string;
  priorSession?: SessionContextPriorSession | null;
  requestRuntimeBinding?: { externalSessionId?: string; cwd?: string } | null;
  requestExternalSessionId?: string | null;
  priorRuns?: PriorRunSummary[];
  allowedWorkDirRoots?: string[];
  env?: Env;
  /** The user's home: an allowed WorkDir root and what `~/` expands to. Defaults to env HOME / USERPROFILE. */
  homeDir?: string;
};

type HomeSource = { env?: Env; homeDir?: string };

const SAFE_ASSISTANT_ID = /^[a-z0-9][a-z0-9-]*$/;

function basenameLabel(value: string): string {
  return path.basename(value) || value;
}

function titleizeId(id: string): string {
  return id
    .split('-')
    .filter(Boolean)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(' ') || id;
}

function realpathExistingDirectory(inputPath: string, issueCode: SessionContextIssue['code']): string {
  let real: string;
  try {
    real = fs.realpathSync(inputPath);
  } catch {
    throw new SessionContextResolutionError({
      code: issueCode,
      severity: 'error',
      message: `WorkDir does not exist: ${inputPath}`,
      target: inputPath,
    });
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch {
    throw new SessionContextResolutionError({
      code: issueCode,
      severity: 'error',
      message: `WorkDir cannot be inspected: ${inputPath}`,
      target: inputPath,
    });
  }
  if (!stat.isDirectory()) {
    throw new SessionContextResolutionError({
      code: 'workdir_not_directory',
      severity: 'error',
      message: `WorkDir is not a directory: ${inputPath}`,
      target: inputPath,
    });
  }
  return real;
}

function isSameOrInside(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveHomeDir(input: HomeSource): string | undefined {
  return input.homeDir?.trim() || input.env?.HOME?.trim() || input.env?.USERPROFILE?.trim() || undefined;
}

function isFilesystemRoot(inputPath: string): boolean {
  const resolved = path.resolve(inputPath);
  if (resolved === path.parse(resolved).root) return true;
  const winResolved = path.win32.resolve(inputPath);
  return winResolved === path.win32.parse(winResolved).root;
}

function defaultUserWorkDirRoots(input: HomeSource): string[] {
  const home = resolveHomeDir(input);
  return !home || isFilesystemRoot(home) ? [] : [home];
}

function expandWorkDirPathHome(inputPath: string, input: HomeSource): string {
  const trimmed = inputPath.trim();
  const home = resolveHomeDir(input);
  // Without a known home `~` stays literal, so the path fails the absolute-path check.
  if (!home) return trimmed;
  if (trimmed === '~') return home;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(home, trimmed.slice(2));
  }
  return trimmed;
}

function isAbsoluteWorkDirPath(inputPath: string): boolean {
  return path.isAbsolute(inputPath) || path.win32.isAbsolute(inputPath);
}

function envAllowedWorkDirRoots(env: Env | undefined): string[] {
  const raw = env?.MINDOS_ALLOWED_WORKDIRS;
  if (!raw) return [];
  return raw
    .split(path.delimiter)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeAllowedRoots(input: ResolveSessionContextInput): string[] {
  const roots = [
    input.mindRoot,
    input.projectRoot,
    ...defaultUserWorkDirRoots(input),
    getRuntimeBindingCwd(input.priorSession ?? {}),
    ...(input.priorRuns ?? []).map((run) => run.cwd).filter((cwd): cwd is string => Boolean(cwd?.trim())),
    ...(input.allowedWorkDirRoots ?? []),
    ...envAllowedWorkDirRoots(input.env),
  ];
  const normalized: string[] = [];
  for (const root of roots) {
    if (!root?.trim()) continue;
    try {
      const real = fs.realpathSync(path.resolve(expandWorkDirPathHome(root, input)));
      if (!normalized.some((existing) => existing === real)) normalized.push(real);
    } catch {
      // Ignore stale configured roots. The requested WorkDir still has to resolve.
    }
  }
  return normalized;
}

function resolveRequestedPath(requested: SessionWorkDir, defaults: HomeSource & { mindRoot: string }): string {
  if (requested.source === 'mind-root') return defaults.mindRoot;
  if (!requested.path?.trim()) {
    throw new SessionContextResolutionError({
      code: 'workdir_missing',
      severity: 'error',
      message: `WorkDir path is required for ${requested.source} sessions.`,
    });
  }
  const expandedPath = expandWorkDirPathHome(requested.path, defaults);
  if (!isAbsoluteWorkDirPath(expandedPath)) {
    throw new SessionContextResolutionError({
      code: 'workdir_relative_path',
      severity: 'error',
      message: 'WorkDir path must be an absolute path or start with ~/.',
      target: requested.path,
    });
  }
  return expandedPath;
}

function resolveWorkDir(input: ResolveSessionContextInput, requested: SessionWorkDir): ResolvedSessionWorkDir {
  const requestedPath = resolveRequestedPath(requested, input);
  const resolvedPath = realpathExistingDirectory(requestedPath, 'workdir_missing');
  const allowedRoots = normalizeAllowedRoots(input);
  if (!allowedRoots.some((root) => isSameOrInside(resolvedPath, root))) {
    throw new SessionContextResolutionError({
      code: 'workdir_outside_allowed_roots',
      severity: 'error',
      message: `WorkDir is outside allowed roots: ${requestedPath}`,
      target: requestedPath,
    });
  }
  return {
    path: resolvedPath,
    label: basenameLabel(resolvedPath),
    source: requested.source,
  };
}

function sessionHasConversation(session: SessionContextPriorSession | null | undefined): boolean {
  return Boolean(session?.messages?.length);
}

function sessionHasRuntimeBinding(session: SessionContextPriorSession | null | undefined): boolean {
  return Boolean(
    session?.runtimeSessionBinding?.externalSessionId?.trim()
    || session?.externalAgentBinding?.externalSessionId?.trim(),
  );
}

function priorSessionHasExternalSessionId(session: SessionContextPriorSession | null | undefined, externalSessionId: string): boolean {
  return Boolean(
    session?.runtimeSessionBinding?.externalSessionId?.trim() === externalSessionId
    || session?.externalAgentBinding?.externalSessionId?.trim() === externalSessionId,
  );
}

function priorRunHasExternalSessionId(runs: PriorRunSummary[] | undefined, externalSessionId: string): boolean {
  return Boolean(runs?.some((run) => (
    run.externalSessionId?.trim() === externalSessionId
    || run.archiveSessionId?.trim() === externalSessionId
  )));
}

function trustedLockedWorkDir(input: ResolveSessionContextInput): string | undefined {
  const priorBindingCwd = getRuntimeBindingCwd(input.priorSession ?? {});
  if (priorBindingCwd) return priorBindingCwd;
  const priorRunCwd = input.priorRuns?.find((run) => run.cwd?.trim())?.cwd;
  if (priorRunCwd) return priorRunCwd;
  const priorWorkDir = input.priorSession ? getEffectiveSessionWorkDir(input.priorSession).path : undefined;
  if (priorWorkDir) return priorWorkDir;
  return undefined;
}

function assertTrustedRuntimeResume(input: ResolveSessionContextInput): void {
  const externalSessionId = input.requestExternalSessionId?.trim();
  if (!externalSessionId) return;
  if (
    priorSessionHasExternalSessionId(input.priorSession, externalSessionId)
    || priorRunHasExternalSessionId(input.priorRuns, externalSessionId)
  ) {
    return;
  }

  throw new SessionContextResolutionError({
    code: 'runtime_resume_untrusted',
    severity: 'error',
    message: 'WorkDir cannot resume an untrusted runtime session. Attach the runtime session first, or start a new session.',
    target: externalSessionId,
  });
}

function assertWorkDirNotMutatedAfterLock(input: ResolveSessionContextInput, resolvedWorkDir: ResolvedSessionWorkDir): void {
  const requestBindingCwd = input.requestRuntimeBinding?.externalSessionId?.trim()
    ? input.requestRuntimeBinding.cwd?.trim()
    : undefined;
  const hasPriorRuns = (input.priorRuns ?? []).length > 0;
  const locked = sessionHasConversation(input.priorSession)
    || sessionHasRuntimeBinding(input.priorSession)
    || hasPriorRuns
    || Boolean(requestBindingCwd);
  if (!locked) return;

  const expectedRaw = trustedLockedWorkDir(input) ?? requestBindingCwd ?? input.mindRoot;
  const expected = realpathExistingDirectory(expectedRaw, 'runtime_cwd_locked');
  if (expected !== resolvedWorkDir.path) {
    throw new SessionContextResolutionError({
      code: requestBindingCwd ? 'runtime_cwd_locked' : 'workdir_changed_after_history',
      severity: 'error',
      message: `WorkDir is locked for this session. Expected ${expected}, got ${resolvedWorkDir.path}.`,
      target: resolvedWorkDir.path,
    });
  }
}

function spaceIssue(code: SessionContextIssue['code'], message: string, target: string): { issue: SessionContextIssue } {
  return { issue: { code, severity: 'warning', message, target } };
}

function validateSpacePath(space: ContextSpaceRef, mindRootReal: string): { real?: string; rel?: string; issue?: SessionContextIssue } {
  const raw = space.path.trim();
  const normalized = raw.replace(/\\/g, '/').trim();
  if (
    !normalized
    || path.posix.isAbsolute(normalized)
    || path.win32.isAbsolute(raw)
    || path.win32.isAbsolute(normalized)
    || normalized.split('/').some((part) => part === '..' || part === '.')
  ) {
    return spaceIssue('space_outside_mind_root', `Space path is not allowed: ${space.path}`, space.path);
  }
  const rel = normalized.replace(/\/+$/g, '');
  if (!rel) return spaceIssue('space_outside_mind_root', `Space path is not allowed: ${space.path}`, space.path);
  if (rel === '.mindos' || rel.startsWith('.mindos/')) {
    return spaceIssue('space_outside_mind_root', `System paths cannot be selected as Spaces: ${space.path}`, space.path);
  }
  const abs = path.join(mindRootReal, rel);
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch {
    return spaceIssue('space_missing', `Selected Space is missing: ${rel}`, rel);
  }
  if (!isSameOrInside(real, mindRootReal)) {
    return spaceIssue('space_outside_mind_root', `Space path resolves outside the Mind root: ${rel}`, rel);
  }
  try {
    if (!fs.statSync(real).isDirectory()) {
      return spaceIssue('space_missing', `Selected Space is not a directory: ${rel}`, rel);
    }
  } catch {
    return spaceIssue('space_missing', `Selected Space cannot be inspected: ${rel}`, rel);
  }
  return { real, rel };
}

function resolveSpaces(selection: SessionContextSelection, mindRoot: string): {
  spaces: ResolvedContextSpace[];
  issues: SessionContextIssue[];
} {
  const mindRootReal = fs.realpathSync(mindRoot);
  const spaces: ResolvedContextSpace[] = [];
  const issues: SessionContextIssue[] = [];
  const seen = new Set<string>();
  for (const space of selection.spaces) {
    const validation = validateSpacePath(space, mindRootReal);
    if (validation.issue) {
      issues.push(validation.issue);
      continue;
    }
    const rel = validation.rel ?? space.path;
    if (seen.has(rel)) continue;
    seen.add(rel);
    spaces.push({
      path: rel,
      label: path.posix.basename(rel),
    });
  }
  return { spaces, issues };
}

function resolveAssistants(selection: SessionContextSelection, mindRoot: string): {
  assistants: ResolvedContextAssistant[];
  issues: SessionContextIssue[];
} {
  const issues: SessionContextIssue[] = [];
  let assistantMap = new Map<string, { id: string; name: string }>();
  try {
    assistantMap = new Map(listLocalAssistants(mindRoot).map((assistant) => [assistant.id, assistant]));
  } catch {
    assistantMap = new Map();
  }

  const assistants: ResolvedContextAssistant[] = [];
  for (const assistant of selection.assistants) {
    if (!SAFE_ASSISTANT_ID.test(assistant.id)) {
      issues.push({
        code: 'assistant_unavailable',
        severity: 'warning',
        message: `Assistant id is invalid: ${assistant.id}`,
        target: assistant.id,
      });
      continue;
    }
    const local = assistantMap.get(assistant.id);
    if (!local && !isMindosBuiltinAssistantId(assistant.id)) {
      issues.push({
        code: 'assistant_missing',
        severity: 'warning',
        message: `Selected Assistant is missing: ${assistant.id}`,
        target: assistant.id,
      });
      continue;
    }
    assistants.push({
      id: assistant.id,
      name: local?.name || titleizeId(assistant.id),
      kind: assistant.kind ?? 'assistant',
    });
  }
  return { assistants, issues };
}

/** Resolves the turn's WorkDir and selection; throws SessionContextResolutionError (the hosts answer 409). */
export function resolveSessionContext(input: ResolveSessionContextInput): SessionContextResolution {
  const requestedWorkDir = normalizeSessionWorkDirForClient(input.requestedWorkDir);
  const requestedSelection = normalizeSessionContextSelectionForClient(input.requestedSelection);
  const resolvedWorkDir = resolveWorkDir(input, requestedWorkDir);
  assertTrustedRuntimeResume(input);
  assertWorkDirNotMutatedAfterLock(input, resolvedWorkDir);
  const spaceResolution = resolveSpaces(requestedSelection, input.mindRoot);
  const assistantResolution = resolveAssistants(requestedSelection, input.mindRoot);
  return {
    requestedWorkDir,
    requestedSelection,
    resolvedWorkDir,
    resolvedSelection: {
      version: 1,
      spaces: spaceResolution.spaces,
      assistants: assistantResolution.assistants,
    },
    issues: [...spaceResolution.issues, ...assistantResolution.issues],
  };
}

type PersistedSessionContext = {
  workDir: SessionWorkDir;
  contextSelection: SessionContextSelection;
};

function isChatSession(value: unknown): value is MindosChatSession {
  return Boolean(
    value
    && typeof value === 'object'
    && typeof (value as { id?: unknown }).id === 'string'
    && Array.isArray((value as { messages?: unknown }).messages),
  );
}

/** The persisted chat session with its WorkDir / selection normalized, read from the host's session store. */
export function readPersistedAgentSession(
  sessionId: string | undefined,
  services: { storePath?: string } = {},
): (MindosChatSession & PersistedSessionContext) | null {
  if (!sessionId) return null;
  const response = handleAgentSessionsGet(services);
  const sessions = Array.isArray(response.body) ? response.body : [];
  const session = sessions.find((item) => item.id === sessionId);
  if (!isChatSession(session)) return null;
  const host = session as MindosChatSession & SessionContextPriorSession;
  return {
    ...session,
    workDir: getEffectiveSessionWorkDir(host),
    contextSelection: getEffectiveSessionContextSelection(host),
  };
}

export function fallbackSessionContextResolution(input: {
  mindRoot: string;
  projectRoot: string;
}): SessionContextResolution {
  const workDir = defaultSessionWorkDir();
  return {
    requestedWorkDir: workDir,
    requestedSelection: defaultSessionContextSelection(),
    resolvedWorkDir: {
      path: fs.realpathSync(input.mindRoot),
      label: basenameLabel(input.mindRoot),
      source: 'mind-root',
    },
    resolvedSelection: {
      version: 1,
      spaces: [],
      assistants: [],
    },
    issues: [],
  };
}
