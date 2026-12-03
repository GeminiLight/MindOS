import path from 'path';
import { getFileContent, getMindRoot, collectAllFiles } from '@/lib/fs';
import { validateFileSize } from '@/lib/api-file-size-validation';
import { truncate } from '@/lib/agent/tools';
import { webRecallHost } from '@/lib/agent/active-recall';
import {
  expandMindosAgentAttachedFiles,
  loadMindosAgentFileContext,
  MINDOS_AGENT_ATTACHMENT_MAX_CHARS,
  recallMindosTurnKnowledgeWithReceipt as recallMindosTurnKnowledgeWithReceiptInCore,
  type MindosAgentFileContext,
  type MindosTurnRecall,
  type MindosTurnRecallInput,
} from '@geminilight/mindos/agent/turn';

/**
 * Web host context loading (files, active recall, receipts). The
 * context-omission signature logic moved to core `agent/turn/context.ts` so
 * both hosts share one implementation; it is re-exported here unchanged
 * (spec-runtime-lane-contract).
 */
export {
  createMindosFileContextSignature,
  fileContextForPrompt,
  fileContextRunMetadata,
  sessionContextRunMetadata,
  shouldInjectFileContext,
  shouldInjectSessionContext,
  type ContextSignatureTarget,
} from '@geminilight/mindos/agent/turn';

export function loadAttachedFileContext(
  attachedFiles: string[] | undefined,
  currentFile: string | undefined,
): MindosAgentFileContext {
  return loadMindosAgentFileContext(attachedFiles, currentFile, {
    readFile: getFileContent,
    truncate,
    maxContentChars: MINDOS_AGENT_ATTACHMENT_MAX_CHARS,
    validateFileSize: (filePath, cumulativeSize) => validateFileSize(path.join(getMindRoot(), filePath), cumulativeSize),
    warn: (message: string, error?: unknown) => console.warn(message, error instanceof Error ? error.message : error),
  });
}

/** Expand attachedFiles entries: directory paths (trailing /) become individual file paths. */
export function expandAttachedFiles(raw: string[]): string[] {
  return expandMindosAgentAttachedFiles(raw, collectAllFiles) ?? raw;
}

/** One chat turn's recall through the shared core pipeline, bound to the Web search and file cache. */
export function recallMindosTurnKnowledgeWithReceipt(input: MindosTurnRecallInput): Promise<MindosTurnRecall> {
  return recallMindosTurnKnowledgeWithReceiptInCore(webRecallHost(input.mindRoot), input);
}

/** A knowledge-base file's text via Web's PDF-aware reader; throws when unreadable. */
export function readKnowledgeText(filePath: string): string {
  return getFileContent(filePath);
}
