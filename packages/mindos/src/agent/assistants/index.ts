/**
 * Built-in assistant catalog: ids, default Markdown prompts, the run
 * permission registry and the assistant-run request builders. Pure and
 * dependency-free so Web UI components, the Next turn runner and the Product
 * Server assistant-runs route share one copy.
 */
export * from './paths.js';
export * from './registry.js';
export * from './runner.js';
export * from './dreaming.js';
export * from './inbox.js';
export * from './echo.js';
export * from './catalog.js';
