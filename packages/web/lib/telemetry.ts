export type TelemetryValue = string | number | boolean;

export interface TelemetryEvent {
  name: string;
  ts: number;
  props?: Record<string, TelemetryValue>;
  durationMs?: number;
}

/** In-process history only; nothing is uploaded. Bounded so a long-lived server never grows it. */
const MAX_HISTORY = 200;

class TelemetryClient {
  private history: TelemetryEvent[] = [];

  track(name: string, props?: Record<string, TelemetryValue>): void {
    this.record({ name, ts: Date.now(), props });
  }

  startTimer(name: string, baseProps?: Record<string, TelemetryValue>) {
    const start = Date.now();
    return (extraProps?: Record<string, TelemetryValue>) => {
      this.record({
        name,
        ts: start,
        durationMs: Date.now() - start,
        props: { ...(baseProps ?? {}), ...(extraProps ?? {}) },
      });
    };
  }

  getEvents(): TelemetryEvent[] {
    return this.history.map((event) => ({ ...event, props: event.props ? { ...event.props } : undefined }));
  }

  reset(): void {
    this.history = [];
  }

  private record(event: TelemetryEvent): void {
    this.history.push(event);
    if (this.history.length > MAX_HISTORY) {
      this.history.splice(0, this.history.length - MAX_HISTORY);
    }
    this.log(event);
  }

  private log(event: TelemetryEvent): void {
    if (process.env.NODE_ENV === 'production') return;
    console.debug('[telemetry]', event.name, event.props ?? '', event.durationMs ? `${event.durationMs}ms` : '');
  }
}

export const telemetry = new TelemetryClient();
