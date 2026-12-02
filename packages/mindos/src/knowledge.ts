export * as git from './knowledge/git/index.js';
export type {
  AgentAuditEvent,
  AgentAuditInput,
  ContentChangeEvent,
  ContentChangeInput,
  ContentChangeSummary,
} from './knowledge/audit/index.js';
export { gitLog, gitShowFile, isGitRepo, type GitLogEntry } from './knowledge/git/index.js';
export * from './knowledge/knowledge-ops/index.js';
export * from './knowledge/context-assets/index.js';
export * from './knowledge/preferences/index.js';
export * from './knowledge/preferences/agent-context.js';
export * from './knowledge/context-feedback/index.js';
export * from './knowledge/learning/index.js';
export * from './knowledge/coevolution/index.js';
export * from './knowledge/transfer/index.js';
export * from './knowledge/method-checks/index.js';
export * from './knowledge/research/index.js';
export * from './knowledge/inquiries/index.js';
export * from './knowledge/method-comparisons/index.js';

export * from './knowledge/longitudinal/index.js';
export * from './knowledge/branch-replay/index.js';

// Port wiring (spec-knowledge-layering-and-export-surface): the knowledge
// facades read agent run data and run capsules through ports declared in the
// knowledge layer. These side-effect imports preserve the historical load
// graph — the facades used to reach the implementations statically
// (method-checks → run-ledger, context-feedback → capsules/store) — so every
// barrel consumer stays wired without knowledge importing upward.
import './agent/ledger/run-ledger.js';
import './agent/capsules/store.js';
