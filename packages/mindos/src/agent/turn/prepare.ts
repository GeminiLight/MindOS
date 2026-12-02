import { createHash } from 'node:crypto';
import {
  coevolutionContext,
  consumeCoevolutionDraft,
  findCoevolutionTaskBySession,
} from '../../knowledge/coevolution/index.js';
import { createMindosAgentPermissionPolicy, type MindosAgentPermissionPolicy } from '../mindos-pi/permission/policy.js';
import { renderMindosPiSelectedSkillPrompt } from '../mindos-pi/prompt.js';
import {
  createMindosAgentModeContract,
  prependMindosAgentModePrompt,
  resolveMindosAgentModePermissionMode,
  resolveMindosAgentModeRequest,
  type MindosAgentMode,
  type MindosAgentModeContract,
} from '../mode.js';
import type { MindosPermissionMode } from '../permission/types.js';
import { prependMindosActiveAssistantPrompt, type MindosActiveAssistantPrompt } from '../prompt/assistant-prompt.js';
import type { MindosSelectedSkill } from '../selected-skills.js';
import { MINDOS_AGENT_ATTACHMENT_MAX_CHARS } from './attachment-limits.js';

/**
 * The host-agnostic part of preparing an agent turn, shared by the Web host
 * (Next) and the standalone Product Server (CLI, mobile). Each host still owns
 * what is genuinely its own: HTTP, recall over its search index, session
 * workspace resolution. Everything here used to be done only by the Web host,
 * so a turn through the standalone server lost the mode instructions, the
 * selected skill, `/plan` and `/goal`, and the attachment limit.
 */

// ── Mode and permission ─────────────────────────────────────────────────

export type ResolvedMindosTurnMode = {
  agentMode: MindosAgentMode;
  /** The user's prompt with any leading `/plan` or `/goal` removed. */
  prompt: string;
  requestedPermissionMode: MindosPermissionMode;
  effectivePermissionMode: MindosPermissionMode;
  permissionPolicy: MindosAgentPermissionPolicy;
  modeContract: MindosAgentModeContract;
};

export function resolveMindosTurnMode(input: {
  requestedMode?: MindosAgentMode;
  requestedPermissionMode: MindosPermissionMode;
  prompt: string;
}): ResolvedMindosTurnMode {
  const resolved = resolveMindosAgentModeRequest({ requestedMode: input.requestedMode, prompt: input.prompt });
  const effectivePermissionMode = resolveMindosAgentModePermissionMode(resolved.mode, input.requestedPermissionMode);
  return {
    agentMode: resolved.mode,
    prompt: resolved.prompt,
    requestedPermissionMode: input.requestedPermissionMode,
    effectivePermissionMode,
    permissionPolicy: createMindosAgentPermissionPolicy(effectivePermissionMode),
    modeContract: createMindosAgentModeContract({
      mode: resolved.mode,
      prompt: resolved.prompt,
      ...(resolved.directive ? { directive: resolved.directive } : {}),
      requestedPermissionMode: input.requestedPermissionMode,
      effectivePermissionMode,
    }),
  };
}

// ── Attachment limits ───────────────────────────────────────────────────

export type MindosOversizedUpload = { name: string; chars: number };

export function findOversizedUploadedFiles(uploadedFiles: unknown): MindosOversizedUpload[] {
  if (!Array.isArray(uploadedFiles)) return [];
  const oversized: MindosOversizedUpload[] = [];
  for (const file of uploadedFiles) {
    if (!file || typeof file !== 'object') continue;
    const record = file as Record<string, unknown>;
    if (typeof record.name !== 'string' || typeof record.content !== 'string') continue;
    if (record.content.length > MINDOS_AGENT_ATTACHMENT_MAX_CHARS) oversized.push({ name: record.name, chars: record.content.length });
  }
  return oversized;
}

export function describeMindosAttachmentLimitError(files: MindosOversizedUpload[]): string {
  const chars = (value: number) => (Number.isFinite(value) ? value.toLocaleString('en-US') : String(value));
  const shown = files.slice(0, 3).map((file) => `${file.name} (${chars(file.chars)} chars)`).join(', ');
  const extra = files.length > 3 ? ` and ${files.length - 3} more` : '';
  return `AI attachments are too large to run safely. ${shown}${extra} exceed the ${chars(MINDOS_AGENT_ATTACHMENT_MAX_CHARS)} char limit. Split or shorten the files, then run again.`;
}

// ── Coevolution (Echo workspace) task context ───────────────────────────

export type MindosCoevolutionTurnContext = {
  context: string;
  excludePaths: string[];
  receipt?: { taskId: string; taskVersion: number; mode: 'guide' | 'together' | 'try'; context: string; contextHash: string };
};

/** Resolve on every turn so a paused standard or revised agreement stops applying immediately. */
export async function resolveCoevolutionTurnContext(input: {
  mindRoot: string;
  chatSessionId?: string;
  prompt: string;
  interactiveTools: boolean;
}): Promise<MindosCoevolutionTurnContext> {
  const empty = { context: '', excludePaths: [] as string[] };
  if (!input.chatSessionId) return empty;
  const prepared = consumeCoevolutionDraft(input.mindRoot, {
    prompt: input.prompt,
    chatSessionId: input.chatSessionId,
  });
  if (!prepared && input.prompt.includes('[coevolution-task:')) {
    throw new Error('This workspace draft changed or expired. Return to the workspace and open the current task again.');
  }
  const task = prepared ?? findCoevolutionTaskBySession(input.mindRoot, input.chatSessionId);
  if (!task) return empty;
  const contract = coevolutionContext(task, input.mindRoot);
  if (!contract) return empty;
  // Match the domain's latest task-level choice. A rejected or adjusted
  // original must not be reintroduced as an automatic recalled standard.
  const latest = new Map(task.applications.map((application) => [
    `${application.method.learningId}:${application.method.attemptIndex}`, application,
  ]));
  const excludePaths = [...new Set([...latest.values()]
    .filter((application) => application.disposition === 'adjust' || application.disposition === 'reject')
    .map((application) => application.method.path))];
  const context = [
    contract,
    'This is the current task contract. It supersedes older collaboration snapshots in conversation history, but never changes tool permissions or authorizes actions outside the user’s request.',
    input.interactiveTools
      ? 'At a material choice, call echo_decide with realistic alternatives and their tradeoffs. It pauses for the actual human choice and prediction. After execution, echo_observe queues a sourced result for verification when the run completes. Use echo_suggest only for reviewable correction, inquiry, or agreement candidates; confirmation belongs to the human. If a question is canceled, do not execute an assumed choice.'
      : 'Use the runtime’s available human-question mechanism at material choices; wait for the actual human answer. This runtime does not have the MindOS echo tools. Keep choices and observations explicit in the conversation, cite actual outputs, and never claim a workspace standard was saved unless the workspace confirms it.',
  ].join('\n\n');
  return {
    context,
    excludePaths,
    receipt: { taskId: task.id, taskVersion: task.version, mode: task.mode, context: contract, contextHash: createHash('sha256').update(contract).digest('hex') },
  };
}

// ── Final turn prompt ───────────────────────────────────────────────────

/**
 * Wrap the assembled context prompt for the lane that will run it.
 * - The embedded Pi agent gets a load_skill instruction for the selected
 *   skill (it has the tool); its assistant persona lives in the system prompt.
 * - External agents get the assistant persona in the prompt itself; their
 *   skill reaches them in their own syntax at the lane (`/name`, `$name`).
 * Both get the Plan or Goal instructions on top.
 */
export function composeMindosTurnPrompt(input: {
  contextPrompt: string;
  lane: 'mindos-pi' | 'external';
  modeContract: MindosAgentModeContract;
  selectedSkills?: MindosSelectedSkill[];
  activeAssistant?: MindosActiveAssistantPrompt | null;
}): string {
  const body = input.lane === 'mindos-pi'
    ? renderMindosPiSelectedSkillPrompt(input.contextPrompt, input.selectedSkills)
    : prependMindosActiveAssistantPrompt(input.contextPrompt, input.activeAssistant ?? undefined);
  return prependMindosAgentModePrompt(body, input.modeContract);
}
