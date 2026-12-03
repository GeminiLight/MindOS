/**
 * Active Recall for the Web host. The pipeline (search → heading-aware chunk
 * rerank → feedback hints → token budget → retrieval receipt) lives in core
 * `agent/turn/recall.ts`, shared with the Product Server; this file only binds
 * it to the Web hybrid search, file cache and token estimate.
 */

import { hybridSearch } from '@/lib/core/hybrid-search';
import { getFileContent } from '@/lib/fs';
import {
  performMindosActiveRecall,
  performMindosActiveRecallWithReceipt,
  type MindosRecallHost,
  type MindosRecallOptions,
  type MindosRecallReceiptContext,
  type MindosRecallResult,
  type MindosRecallWithReceiptResult,
} from '@geminilight/mindos/agent/turn';
import { estimateStringTokens } from './context';

export type RecallResult = MindosRecallResult;
export type RecallOptions = MindosRecallOptions;
export type ActiveRecallReceiptContext = MindosRecallReceiptContext;
export type ActiveRecallWithReceiptResult = MindosRecallWithReceiptResult;

export function webRecallHost(mindRoot: string): MindosRecallHost {
  return {
    search: (query, options) => hybridSearch(mindRoot, query, options),
    readFile: getFileContent,
    estimateTokens: estimateStringTokens,
  };
}

export function performActiveRecall(mindRoot: string, userQuery: string, options?: Partial<RecallOptions>): Promise<RecallResult[]> {
  return performMindosActiveRecall(webRecallHost(mindRoot), mindRoot, userQuery, options);
}

export function performActiveRecallWithReceipt(
  mindRoot: string,
  userQuery: string,
  options?: Partial<RecallOptions>,
  context: ActiveRecallReceiptContext = {},
): Promise<ActiveRecallWithReceiptResult> {
  return performMindosActiveRecallWithReceipt(webRecallHost(mindRoot), mindRoot, userQuery, options, context);
}
