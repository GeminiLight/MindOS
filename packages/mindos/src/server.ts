export * from './server/index.js';

// Content handlers' library functions the Web host calls outside the route
// table (agent lint/dreaming tools, inbox document expansion).
export {
  createDefaultInboxDocumentExtractors,
  expandInboxDocumentCaptures,
  type InboxDocumentExtractorOptions,
  type InboxDocumentExtractors,
} from './server/handlers/inbox-document-capture.js';
export { runLint, type LintOptions, type LintReport } from './server/handlers/lint.js';
export { formatDreamingReport, runDreaming, type DreamingOptions, type DreamingRun } from './server/handlers/dreaming.js';
