import { createHash, randomUUID } from 'node:crypto';
import { readContextAssetRegistry } from '../context-assets/registry.js';
import { writeRetrievalReceipt, type RetrievalReceiptSelection } from '../../retrieval/receipt.js';
import {
  estimateMindosTokens,
  performMindosActiveRecallWithReceipt,
  type MindosRecallHost,
  type MindosRecallWithReceiptResult,
} from './active-recall.js';

/**
 * Recall for one chat turn: automatic recall (or a recorded skip when the
 * user turned it off) plus a receipt for explicitly attached approved
 * methods. Every host calls this, so the turn's prompt and its run capsule
 * get the same knowledge and the same receipt ids wherever the turn runs.
 */

/**
 * The prepared file context of a turn, as far as receipts need it (structurally
 * the agent's MindosRecallFileContext; knowledge sits below agent).
 */
export type MindosRecallFileContext = {
  contextParts: string[];
  failedFiles: string[];
  fileReferences?: Array<{ path: string; label: 'attached' | 'current' }>;
  mode?: 'full' | 'reference';
};

export type MindosActiveRecallSettings = {
  enabled?: boolean;
  maxTokens?: number;
  maxFiles?: number;
  minScore?: number;
};

export type MindosTurnRecallInput = {
  mindRoot: string;
  chatSessionId?: string;
  lastUserContent: string;
  currentFile?: string;
  attachedFiles?: string[];
  /** Task-specific exclusions apply only to automatic recall, never explicit file context. */
  excludePaths?: string[];
  sessionSpaces: Array<{ path: string }>;
  activeRecall?: MindosActiveRecallSettings;
  fileContext?: MindosRecallFileContext;
};

export type MindosTurnRecall = Pick<MindosRecallWithReceiptResult, 'items' | 'metadata'>;

export async function recallMindosTurnKnowledgeWithReceipt(host: MindosRecallHost, input: MindosTurnRecallInput): Promise<MindosTurnRecall> {
  const recalled = await recallAutomaticKnowledge(host, input);
  const attached = input.fileContext
    ? recordMindosAttachedMethodReceipt(input.mindRoot, input.lastUserContent, input.fileContext, input.chatSessionId, host.estimateTokens)
    : null;
  if (!attached) return recalled;
  return { items: recalled.items, metadata: {
    ...recalled.metadata,
    retrievalReceiptIds: [...(recalled.metadata.retrievalReceiptId ? [recalled.metadata.retrievalReceiptId] : []), attached.id],
    retrievalSelectedAssetIds: [...new Set([...recalled.metadata.retrievalSelectedAssetIds, ...attached.selections.map(item => item.assetId)])],
  } };
}

/** Receipt ids and selected asset ids of a turn's recall, for its run capsule. */
export function mindosTurnRecallCapsuleIds(metadata: MindosTurnRecall['metadata']): { receiptIds: string[]; assetIds: string[] } {
  return {
    receiptIds: [...new Set([...(metadata.retrievalReceiptId ? [metadata.retrievalReceiptId] : []), ...(metadata.retrievalReceiptIds ?? [])])],
    assetIds: [...metadata.retrievalSelectedAssetIds],
  };
}

async function recallAutomaticKnowledge(host: MindosRecallHost, input: MindosTurnRecallInput): Promise<MindosTurnRecall> {
  const activeRecall = input.activeRecall ?? {};
  const options = {
    maxTokens: activeRecall.maxTokens,
    maxFiles: activeRecall.maxFiles,
    minScore: activeRecall.minScore,
    excludePaths: [...new Set([
      ...(input.currentFile ? [input.currentFile] : []),
      ...(input.attachedFiles ?? []),
      ...(input.excludePaths ?? []),
    ])],
    preferredPaths: input.sessionSpaces.map((space) => space.path),
  };
  const session = input.chatSessionId ? { chatSessionId: input.chatSessionId } : {};
  if (activeRecall.enabled === false) {
    const skipped = await performMindosActiveRecallWithReceipt(host, input.mindRoot, input.lastUserContent, options, { ...session, trigger: 'disabled', skip: true });
    return { items: skipped.items, metadata: skipped.metadata };
  }
  try {
    const result = await performMindosActiveRecallWithReceipt(host, input.mindRoot, input.lastUserContent, options, session);
    return { items: result.items, metadata: result.metadata };
  } catch (error) {
    console.warn('[agent-turn] Active recall failed, continuing without:', error);
    return { items: [], metadata: { retrievalSelectedAssetIds: [], retrievalOutcome: 'error' } };
  }
}

/** Evidence of prepared context only; a linked run and its output establish later stages. */
export function recordMindosAttachedMethodReceipt(
  root: string,
  query: string,
  context: MindosRecallFileContext,
  chatSessionId?: string,
  estimateTokens: (text: string) => number = estimateMindosTokens,
) {
  if (context.mode !== 'full' || !context.contextParts.length) return null;
  try {
    const assets = readContextAssetRegistry(root).assets;
    const selections: RetrievalReceiptSelection[] = [];
    const seen = new Set<string>();
    for (const reference of context.fileReferences ?? []) {
      if (seen.has(reference.path) || context.failedFiles.includes(reference.path)) continue;
      seen.add(reference.path);
      const label = reference.label === 'attached' ? 'Attached' : 'Current';
      const prefix = `### ${label} file from the MindOS knowledge base: ${reference.path}\n\n`;
      const part = context.contextParts.find((item) => item.startsWith(prefix));
      if (!part) continue;
      // Hash the actual prepared body, not a second disk read or the weak cache signature.
      // A truncated body cannot match a full approved method and is not attributed to it.
      const body = part.slice(prefix.length);
      const hash = createHash('sha256').update(body).digest('hex');
      const asset = assets.find((item) => item.path === reference.path && item.source.kind === 'echo-card' && item.status === 'active' && item.contentHash === hash);
      if (!asset) continue;
      selections.push({ assetId: asset.id, path: asset.path, score: 1, estimatedTokens: estimateTokens(body), truncated: false,
        reason: 'Explicitly attached approved method; context prepared, behavior not yet evaluated.',
        contentHash: hash, sourceContentHash: hash, assetVersion: asset.version });
    }
    if (!selections.length) return null;
    const now = new Date().toISOString();
    const tokens = selections.reduce((sum, item) => sum + item.estimatedTokens, 0);
    return writeRetrievalReceipt(root, {
      id: 'method-context-' + randomUUID(), query, strategy: 'explicit-approved-method-context-v1', outcome: 'selected', startedAt: now, completedAt: now,
      budget: { maxFiles: selections.length, maxTokens: tokens, minScore: 0, timeoutMs: 0 },
      scope: { preferredPaths: selections.map(item => item.path), excludePaths: [] }, candidates: selections.map(({ assetId, path, score, reason }) => ({ assetId, path, score, reason, selected: true })), selections,
      totals: { candidateCount: selections.length, selectedCount: selections.length, usedTokens: tokens },
      metadata: { ...(chatSessionId ? { chatSessionId } : {}), trigger: 'explicit-method-context' },
    });
  } catch { return null; } // Missing observability must not destroy the user's prepared task.
}
