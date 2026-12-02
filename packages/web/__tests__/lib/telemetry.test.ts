import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { telemetry } from '@/lib/telemetry';

describe('telemetry', () => {
  beforeEach(() => {
    telemetry.reset();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    telemetry.reset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('records tracked events', () => {
    telemetry.track('search.api.request', { queryLen: 12, success: true });

    expect(telemetry.getEvents()).toEqual([
      {
        name: 'search.api.request',
        ts: new Date('2024-01-01T00:00:00.000Z').getTime(),
        props: { queryLen: 12, success: true },
      },
    ]);
  });

  it('records duration and merges timer props', () => {
    const stop = telemetry.startTimer('search.core.query', { queryLen: 5 });

    vi.advanceTimersByTime(25);
    stop({ resultCount: 2 });

    expect(telemetry.getEvents()).toEqual([
      {
        name: 'search.core.query',
        ts: new Date('2024-01-01T00:00:00.000Z').getTime(),
        durationMs: 25,
        props: { queryLen: 5, resultCount: 2 },
      },
    ]);
  });

  it('keeps only the most recent 200 events', () => {
    for (let i = 0; i < 250; i++) telemetry.track(`event.${i}`);
    const events = telemetry.getEvents();
    expect(events).toHaveLength(200);
    expect(events[0].name).toBe('event.50');
  });
});
