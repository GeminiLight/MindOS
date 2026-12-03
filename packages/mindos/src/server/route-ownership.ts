export type MindosWebApiRouteOwner =
  | 'product-owned'
  | 'host-owned'
  | 'optional-capability';

export type MindosWebApiRouteAdapter =
  | 'mindos-app'
  | 'stream'
  | 'host'
  | 'optional-capability';

export type MindosWebApiRouteRisk = 'low' | 'medium' | 'high';

export type MindosWebApiRouteOwnership = {
  path: string;
  webRouteFile: string;
  owner: MindosWebApiRouteOwner;
  adapter: MindosWebApiRouteAdapter;
  phase: string;
  risk: MindosWebApiRouteRisk;
  residualRisk: string;
};

function route(
  path: string,
  owner: MindosWebApiRouteOwner,
  adapter: MindosWebApiRouteAdapter,
  phase: string,
  risk: MindosWebApiRouteRisk,
  residualRisk: string,
): MindosWebApiRouteOwnership {
  return {
    path,
    webRouteFile: `packages/web/app${path}/route.ts`,
    owner,
    adapter,
    phase,
    risk,
    residualRisk,
  };
}

/** Routes served by the shared Hono route table via `delegateToMindos`; the Web file is a one-line delegation. */
const delegated = (path: string, risk: MindosWebApiRouteRisk = 'low') =>
  route(
    path,
    'product-owned',
    'mindos-app',
    'Phase 7: unified Hono route table delegation',
    risk,
    'Served by the shared route table through handleMindosRequest; the Next file only injects host services.',
  );

const optional = (
  path: string,
  phase: string,
  risk: MindosWebApiRouteRisk,
  residualRisk: string,
) => route(path, 'optional-capability', 'optional-capability', phase, risk, residualRisk);

const host = (path: string, residualRisk: string, risk: MindosWebApiRouteRisk = 'medium') =>
  route(path, 'host-owned', 'host', 'Host-owned', risk, residualRisk);

export const MINDOS_WEB_API_ROUTE_OWNERSHIP: MindosWebApiRouteOwnership[] = [
  delegated('/api/a2a/agents', 'medium'),
  delegated('/api/a2a/delegations', 'medium'),
  delegated('/api/a2a/discover', 'medium'),
  delegated('/api/a2a', 'medium'),
  delegated('/api/acp/config', 'high'),
  delegated('/api/acp/detect', 'medium'),
  delegated('/api/acp/install', 'high'),
  delegated('/api/acp/registry', 'medium'),
  delegated('/api/acp/session', 'high'),
  delegated('/api/agent-activity'),
  delegated('/api/agent/pending-actions', 'high'),
  delegated('/api/agent/automation-approval', 'high'),
  delegated('/api/agent-runs', 'medium'),
  delegated('/api/agent-run-capsules', 'medium'),
  delegated('/api/agent-run-capsules/[capsuleId]/recovery', 'high'),
  delegated('/api/agent-runs/cancel', 'high'),
  delegated('/api/agent-runs/reattach', 'high'),
  host('/api/assistant-runs', 'Assistant run execution currently normalizes assistant requests and delegates into the Web Ask runner; Product Server owns the profile registry only until Runtime Context and Schedule persistence are promoted.', 'medium'),
  delegated('/api/assistants', 'medium'),
  delegated('/api/agent-runtimes', 'medium'),
  delegated('/api/agent-runtimes/external-sessions', 'medium'),
  delegated('/api/agent-runtimes/session-projections', 'medium'),
  delegated('/api/agent-runtimes/artifact-projections', 'medium'),
  delegated('/api/agent-runtimes/control-plane', 'high'),
  delegated('/api/agent-runtimes/readiness', 'medium'),
  delegated('/api/agent-runtimes/extensions', 'high'),
  delegated('/api/agent-runtimes/extensions/preflight', 'high'),
  delegated('/api/agent-runtimes/extensions/install', 'high'),
  delegated('/api/agent-runtimes/codex/models', 'medium'),
  delegated('/api/agent-runtimes/codex/threads', 'medium'),
  delegated('/api/agent-runtimes/codex/threads/[threadId]', 'medium'),
  delegated('/api/agent-runtimes/codex/threads/[threadId]/archive', 'medium'),
  delegated('/api/agent-runtimes/codex/threads/[threadId]/fork', 'medium'),
  delegated('/api/agent-runtimes/codex/threads/[threadId]/unarchive', 'medium'),
  delegated('/api/agents/copy-skill', 'high'),
  delegated('/api/agents/custom/detect', 'medium'),
  delegated('/api/agents/custom', 'high'),
  delegated('/api/agent-capabilities', 'medium'),
  delegated('/api/agent/sessions'),
  route('/api/agent/sessions/[sessionId]/turns', 'product-owned', 'stream', 'Phase 6: generated client and stream adapter', 'high', 'Canonical session/turn route for agent execution.'),
  delegated('/api/agent/runtime-permission', 'high'),
  delegated('/api/agent/user-question', 'high'),
  delegated('/api/auth', 'high'),
  delegated('/api/backlinks'),
  delegated('/api/bootstrap'),
  delegated('/api/changes'),
  delegated('/api/channels/verify', 'medium'),
  delegated('/api/connections', 'high'),
  delegated('/api/studio/automation-events', 'high'),
  delegated('/api/connect'),
  delegated('/api/echo', 'medium'),
  delegated('/api/echo/replays', 'medium'),
  delegated('/api/echo/experiences', 'medium'),
  delegated('/api/echo/agent-hooks', 'medium'),
  delegated('/api/echo/cards', 'medium'),
  delegated('/api/echo/imprints', 'medium'),
  delegated('/api/echo/corrections', 'medium'),
  delegated('/api/echo/coevolution', 'medium'),
  delegated('/api/echo/inquiries', 'medium'),
  delegated('/api/echo/inquiries/methods', 'medium'),
  delegated('/api/echo/learning', 'medium'),
  delegated('/api/echo/longitudinal', 'medium'),
  delegated('/api/echo/method-checks', 'medium'),
  delegated('/api/echo/method-comparisons', 'medium'),
  delegated('/api/echo/research', 'medium'),
  delegated('/api/echo/research/export', 'medium'),
  delegated('/api/echo/research/invitations', 'medium'),
  delegated('/api/echo/research/reviewers', 'medium'),
  delegated('/api/echo/transfer', 'medium'),
  delegated('/api/study/longitudinal/[id]', 'high'),
  delegated('/api/study/longitudinal/[id]/session', 'high'),
  delegated('/api/study/participate/[id]', 'high'),
  delegated('/api/study/participate/[id]/session', 'high'),
  delegated('/api/study/review/[id]', 'high'),
  delegated('/api/study/review/[id]/session', 'high'),
  delegated('/api/embedding', 'medium'),
  route('/api/events', 'product-owned', 'stream', 'Phase 7: server event stream adapter', 'medium', 'Single SSE stream for tree / agent-run / skills / MCP / sync change notifications; the Next route wraps the Product Server frame iterator in a ReadableStream and must stay a thin adapter without host-side event sources.'),
  delegated('/api/export', 'high'),
  delegated('/api/extract-docx', 'high'),
  delegated('/api/extract-pdf', 'high'),
  delegated('/api/file/import', 'high'),
  delegated('/api/file/raw'),
  delegated('/api/file', 'high'),
  delegated('/api/files'),
  delegated('/api/git'),
  delegated('/api/graph'),
  delegated('/api/health'),
  delegated('/api/im/activity', 'medium'),
  delegated('/api/im/config', 'high'),
  delegated('/api/im/feishu/long-connection/event', 'medium'),
  delegated('/api/im/feishu/oauth', 'high'),
  delegated('/api/im/feishu/oauth/callback', 'high'),
  delegated('/api/im/feishu/long-connection', 'high'),
  delegated('/api/im/status', 'medium'),
  delegated('/api/im/test', 'medium'),
  delegated('/api/im/webhook-status', 'medium'),
  delegated('/api/im/webhook/feishu', 'high'),
  delegated('/api/inbox/clip', 'high'),
  delegated('/api/inbox', 'medium'),
  delegated('/api/init', 'high'),
  delegated('/api/lint', 'medium'),
  delegated('/api/dreaming', 'medium'),
  delegated('/api/mcp/agents', 'high'),
  delegated('/api/mcp/copy-server', 'high'),
  delegated('/api/mcp/direct-tools', 'medium'),
  delegated('/api/mcp/install-skill', 'high'),
  delegated('/api/mcp/install', 'high'),
  delegated('/api/mcp/verify', 'medium'),
  delegated('/api/mcp/restart', 'high'),
  delegated('/api/mcp/status'),
  delegated('/api/mcp/token/reveal', 'high'),
  delegated('/api/mcp/tools', 'medium'),
  delegated('/api/mcp/uninstall', 'high'),
  delegated('/api/monitoring', 'medium'),
  optional('/api/obsidian-plugins', 'Phase 5: content ingestion optional capabilities', 'medium', 'Obsidian plugin lifecycle state is still Web-owned while the compatibility host remains an optional runtime surface.'),
  optional('/api/obsidian-plugins/package', 'Phase 5: plugin optional capabilities', 'high', 'Read-only package approval subjects use Product byte snapshots; Web validates existing Obsidian manifests. Fingerprints do not grant runtime authority.'),
  optional('/api/obsidian-plugins/data', 'Phase 5: plugin optional capabilities', 'high', 'Product persists bounded plugin JSON with code/Vault binding and revision conflicts. Web authenticates requests; Desktop main separately enforces native configuration consent and session revocation.'),
  optional('/api/obsidian-plugins/vault', 'Phase 5: plugin optional capabilities', 'high', 'Product provides bounded visible Vault snapshots pinned to code and Vault identity. Desktop main enforces optional native read consent; API authentication alone does not represent native consent.'),
  optional('/api/obsidian-plugins/markdown-code-blocks', 'Phase 5: plugin optional capabilities', 'medium', 'Obsidian markdown code block snapshots remain Web-owned while document render hooks are still an optional compatibility surface.'),
  optional('/api/obsidian-plugins/markdown-post-processors', 'Phase 5: plugin optional capabilities', 'medium', 'Obsidian markdown post processor snapshots remain Web-owned while document render hooks are still an optional compatibility surface.'),
  optional('/api/obsidian-plugins/native-query', 'Phase 5: plugin optional capabilities', 'medium', 'Obsidian native query previews remain Web-owned because they read vault metadata and should stay behind the optional plugin capability boundary.'),
  optional('/api/obsidian-plugins/settings', 'Phase 5: content ingestion optional capabilities', 'medium', 'Obsidian plugin settings remain Web-owned and should be modeled as an optional Product compatibility capability.'),
  optional('/api/obsidian-plugins/styles', 'Phase 5: plugin optional capabilities', 'medium', 'Obsidian plugin stylesheet snapshots remain Web-owned and require scoped host enforcement before any browser injection.'),
  optional('/api/obsidian-plugins/views', 'Phase 5: plugin optional capabilities', 'medium', 'Obsidian plugin view snapshots remain Web-owned while custom view hosting is still an optional compatibility surface.'),
  delegated('/api/obsidian/migration-report'),
  optional('/api/obsidian/compat-report', 'Phase 5: content ingestion optional capabilities', 'medium', 'Obsidian compatibility reporting remains Web-owned and should use optional capability diagnostics.'),
  optional('/api/obsidian/import', 'Phase 5: content ingestion optional capabilities', 'high', 'Obsidian import remains a Web-owned bulk write path and needs optional capability size limits and rollback.'),
  optional('/api/plugins/catalog', 'Phase 5: plugin optional capabilities', 'medium', 'Plugin catalog aggregation remains Web-owned while MindOS renderers and Obsidian imported plugins converge under the optional plugin capability model.'),
  optional('/api/plugins/surfaces', 'Phase 5: plugin optional capabilities', 'medium', 'Plugin surface aggregation is still Web-owned while Obsidian compatibility and renderer plugin surfaces remain optional runtime capabilities.'),
  delegated('/api/recent-files'),
  delegated('/api/restart', 'high'),
  delegated('/api/search/prewarm'),
  delegated('/api/search'),
  delegated('/api/context-assets'),
  delegated('/api/retrieval-receipts'),
  delegated('/api/context-feedback', 'high'),
  delegated('/api/studio/automations', 'high'),
  delegated('/api/views', 'high'),
  delegated('/api/views/v2', 'high'),
  delegated('/api/context-work', 'high'),
  delegated('/api/settings/list-models', 'medium'),
  delegated('/api/settings/model-thinking', 'medium'),
  delegated('/api/settings/reset-token', 'high'),
  delegated('/api/settings', 'medium'),
  delegated('/api/settings/test-key', 'medium'),
  delegated('/api/setup/check-path', 'medium'),
  delegated('/api/setup/check-port', 'medium'),
  delegated('/api/setup/generate-token', 'medium'),
  delegated('/api/setup/ls', 'medium'),
  delegated('/api/setup', 'high'),
  delegated('/api/skill-market/search', 'medium'),
  delegated('/api/skills', 'high'),
  delegated('/api/skills/matrix', 'high'),
  delegated('/api/skills/runtime-matches', 'medium'),
  delegated('/api/space-overview'),
  delegated('/api/sync', 'high'),
  delegated('/api/tree-version'),
  delegated('/api/uninstall', 'high'),
  delegated('/api/update-check'),
  delegated('/api/update-status'),
  delegated('/api/update', 'high'),
  delegated('/api/workflows', 'medium'),
];

const ownershipByPath = new Map(MINDOS_WEB_API_ROUTE_OWNERSHIP.map((route) => [route.path, route]));

export function getMindosWebApiRouteOwnership(path: string): MindosWebApiRouteOwnership | undefined {
  return ownershipByPath.get(path);
}
