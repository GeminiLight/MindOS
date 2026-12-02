# Integration Tests

Cross-service tests that verify the MCP server correctly communicates with the App REST API.

## Prerequisites

```bash
pnpm --filter @geminilight/mindos build
```

## Running

```bash
# Start the app server first
npm run dev

# Run integration tests (requires app to be running)
npx vitest run --config tests/integration/vitest.config.ts
```

## Writing tests

- Tests should verify the MCP → App API contract (request/response shapes)
- Each MCP tool should have at least one integration test
- Use a temporary MIND_ROOT directory to avoid polluting real data

## Real-agent smoke test (ACP)

`acp-real-agents.test.ts` drives the real `codex-acp` and `claude-agent-acp` adapters through MindOS's ACP lane. It covers seven scenarios:

- new turn
- resume (remembers the earlier turn)
- Auto → Ask approval allowed
- approval denied
- pooled process reuse, and a new process when the env changes
- fork
- cancel

It spends tokens and needs the CLIs signed in, so it is skipped unless you name the agents:

```bash
pnpm --filter @geminilight/mindos build
MINDOS_REAL_AGENTS=codex,claude pnpm run test:integration -- acp-real-agents
```

Run it before bumping `PINNED_ACP_ADAPTERS` (`packages/mindos/src/agent/runtime/agent-descriptor-table.ts`) or changing the ACP lane. No app server is needed.
