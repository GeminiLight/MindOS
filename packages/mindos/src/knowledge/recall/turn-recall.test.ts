import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reviewEchoPromotionCandidate } from '../context-assets/echo-promotion.js';
import { updateContextAssetStatus } from '../context-assets/registry.js';
import { listRetrievalReceipts } from '../../retrieval/receipt.js';
import { loadMindosAgentFileContext } from '../../agent/turn/index.js';
import type { MindosRecallHost } from './active-recall.js';
import { mindosTurnRecallCapsuleIds, recallMindosTurnKnowledgeWithReceipt, recordMindosAttachedMethodReceipt } from './turn-recall.js';
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'attached-method-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
function approved() { return reviewEchoPromotionCandidate(root, { decision: 'approve', candidate: { id: 'method-trial', kind: 'playbook', title: 'Check design', content: 'Check the research design before causal claims.', source: { label: 'Work correction', sessions: [{ id: 'source', messageRefs: [{ messageIndex: 0, role: 'user', quote: 'Check the design before that claim.' }] }] } } }); }
const load = (file: string) => ({ ...loadMindosAgentFileContext([file], undefined, { readFile: p => fs.readFileSync(path.join(root, p), 'utf8') }), mode: 'full' as const });
it('records the exact approved contents that will enter the prompt, without reading newer file contents', () => {
 const method = approved(), context = load(method.targetPath!);
 fs.writeFileSync(path.join(root, method.targetPath!), 'newer contents after prompt preparation');
 const receipt = recordMindosAttachedMethodReceipt(root, 'Review a new study', context, 'trial-session');
 expect(receipt?.selections).toEqual([expect.objectContaining({ assetId: method.assetId, assetVersion: 1, sourceContentHash: expect.stringMatching(/^[a-f0-9]{64}$/), contentHash: expect.stringMatching(/^[a-f0-9]{64}$/), truncated: false })]);
 expect(receipt?.metadata).toMatchObject({ chatSessionId: 'trial-session', trigger: 'explicit-method-context' });
 expect(recordMindosAttachedMethodReceipt(root, 'Review', load(method.targetPath!), 'trial-session')).toBeNull();
});
it('does not attribute references, truncated, failed, empty or paused context to an approved method', () => {
 const method = approved(), context = load(method.targetPath!);
 expect(recordMindosAttachedMethodReceipt(root, 'Review', { ...context, mode: 'reference', contextParts: [] })).toBeNull();
 expect(recordMindosAttachedMethodReceipt(root, 'Review', { ...context, contextParts: [context.contextParts[0].slice(0, -5)] })).toBeNull();
 expect(recordMindosAttachedMethodReceipt(root, 'Review', { ...context, failedFiles: [method.targetPath!] })).toBeNull();
 expect(recordMindosAttachedMethodReceipt(root, 'Review', { contextParts: [], failedFiles: [] })).toBeNull();
 updateContextAssetStatus(root, method.assetId!, 'deprecated');
 expect(recordMindosAttachedMethodReceipt(root, 'Review', context)).toBeNull();
});
it('does not block a task when its evidence cannot be saved', () => {
 const method = approved(), context = load(method.targetPath!);
 fs.writeFileSync(path.join(root, '.mindos/retrieval-receipts'), 'blocks evidence directory');
 expect(recordMindosAttachedMethodReceipt(root, 'Review', context)).toBeNull();
});


function hostOver(files: Record<string, string>, search: MindosRecallHost['search'] = async () => Object.keys(files).map(file => ({ path: file, snippet: files[file]!.slice(0, 40), score: 5 }))): MindosRecallHost & { search: ReturnType<typeof vi.fn> } {
  return {
    search: vi.fn(search),
    readFile: (file) => { if (!(file in files)) throw new Error('ENOENT'); return files[file]!; },
  };
}

describe('turn recall', () => {
  it('leaves out the current file, attachments and task exclusions, without changing the caller’s lists', async () => {
    const host = hostOver({
      'current.md': 'deploy notes in the current file',
      'explicit.md': 'deploy notes attached explicitly',
      'methods/adjusted.md': 'deploy notes the task excluded',
      'notes/other.md': 'deploy notes elsewhere in the knowledge base',
    });
    const attachedFiles = ['explicit.md'];
    const recall = await recallMindosTurnKnowledgeWithReceipt(host, {
      mindRoot: root, lastUserContent: 'deploy notes', currentFile: 'current.md', attachedFiles,
      excludePaths: ['methods/adjusted.md'], sessionSpaces: [],
    });
    expect(recall.items.map(item => item.path)).toEqual(['notes/other.md']);
    expect(attachedFiles).toEqual(['explicit.md']);
    expect(listRetrievalReceipts(root)[0]?.scope.excludePaths).toEqual(['current.md', 'explicit.md', 'methods/adjusted.md']);
  });

  it('applies the user’s budget and prefers the session’s Spaces', async () => {
    const host = hostOver({ 'a.md': 'deploy guide one', 'b.md': 'deploy guide two', 'Projects/One/c.md': 'deploy guide three' });
    const recall = await recallMindosTurnKnowledgeWithReceipt(host, {
      mindRoot: root, chatSessionId: 'chat-1', lastUserContent: 'deploy guide',
      sessionSpaces: [{ path: 'Projects/One' }], activeRecall: { maxFiles: 1, maxTokens: 800, minScore: 0.5 },
    });
    expect(host.search).toHaveBeenCalledWith('deploy guide', { limit: 4 });
    expect(recall.items.map(item => item.path)).toEqual(['Projects/One/c.md']);
    const receipt = listRetrievalReceipts(root)[0]!;
    expect(recall.metadata).toMatchObject({ retrievalReceiptId: receipt.id, retrievalOutcome: 'selected' });
    expect(receipt.budget).toMatchObject({ maxFiles: 1, maxTokens: 800, minScore: 0.5 });
    expect(receipt.metadata).toMatchObject({ chatSessionId: 'chat-1' });
  });

  it('records a skipped receipt without searching when recall is turned off', async () => {
    const host = hostOver({ 'a.md': 'anything' });
    const recall = await recallMindosTurnKnowledgeWithReceipt(host, {
      mindRoot: root, chatSessionId: 'chat-off', lastUserContent: 'do not search', sessionSpaces: [], activeRecall: { enabled: false },
    });
    expect(host.search).not.toHaveBeenCalled();
    expect(recall.items).toEqual([]);
    expect(recall.metadata.retrievalOutcome).toBe('skipped');
    expect(listRetrievalReceipts(root)[0]?.metadata).toMatchObject({ chatSessionId: 'chat-off', trigger: 'disabled' });
  });

  it('answers with no recalled knowledge when search fails or times out', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = hostOver({}, async () => { throw new Error('index unavailable'); });
    const failed = await recallMindosTurnKnowledgeWithReceipt(failing, { mindRoot: root, lastUserContent: 'find a note', sessionSpaces: [] });
    expect(failed.items).toEqual([]);
    expect(failed.metadata.retrievalOutcome).toBe('error');
  });

  it('links both the automatic and the attached-method receipt to the run', async () => {
    const method = approved();
    const host = hostOver({ 'notes/other.md': 'research design checklist for studies' });
    const recall = await recallMindosTurnKnowledgeWithReceipt(host, {
      mindRoot: root, lastUserContent: 'research design', attachedFiles: [method.targetPath!], sessionSpaces: [], fileContext: load(method.targetPath!),
    });
    const ids = mindosTurnRecallCapsuleIds(recall.metadata);
    expect(ids.receiptIds).toHaveLength(2);
    expect(ids.assetIds).toContain(method.assetId);
    expect(new Set(listRetrievalReceipts(root).map(receipt => receipt.id))).toEqual(new Set(ids.receiptIds));
  });
});
