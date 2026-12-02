import { describe, it, expect } from 'vitest';
import { testMindRoot } from '../setup';
import { appendAgentAuditEvent, listAgentAuditEvents } from '../../lib/core/agent-audit-log';

// Storage, redaction and migration are covered by core's
// server/handlers/audit-log.test.ts. This checks the Web call shape only.
describe('core/agent-audit-log (Web wrapper)', () => {
  it('appends one event and returns it with an action summary', () => {
    const event = appendAgentAuditEvent(testMindRoot, {
      ts: '2026-03-25T00:00:00.000Z',
      tool: 'mindos_read_file',
      params: { path: 'README.md' },
      result: 'ok',
    });

    expect(event.actionSummary).toContain('mindos_read_file ok target=README.md');
    expect(listAgentAuditEvents(testMindRoot, 10)).toEqual([event]);
  });
});
