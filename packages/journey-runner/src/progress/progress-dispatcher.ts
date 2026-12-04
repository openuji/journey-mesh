import { withDeadline } from "../deadlines.js";
import type {
  JourneyProgressEvent,
  JourneyProgressSink
} from "./contracts.js";

export const defaultProgressTimeoutMs = 5_000;

export type ProgressDispatcherOptions = Readonly<{
  timeoutMs?: number;
  withoutExecutionTimer?: <T>(work: () => Promise<T> | T) => Promise<T>;
}>;

/**
 * Sinks are awaited in registration order under a bounded per-sink deadline outside
 * the functional execution clock. Progress is best-effort: failures are ignored, and
 * a sink that times out is disabled for the remainder of the run.
 */
export class JourneyProgressDispatcher {
  private readonly disabled = new Set<JourneyProgressSink>();
  private readonly timeoutMs: number;
  private readonly withoutExecutionTimer?: <T>(work: () => Promise<T> | T) => Promise<T>;

  constructor(
    private readonly sinks: readonly JourneyProgressSink[],
    options: number | ProgressDispatcherOptions = defaultProgressTimeoutMs
  ) {
    if (typeof options === "number") {
      this.timeoutMs = options;
    } else {
      this.timeoutMs = options.timeoutMs ?? defaultProgressTimeoutMs;
      this.withoutExecutionTimer = options.withoutExecutionTimer;
    }
  }

  async publish(event: JourneyProgressEvent): Promise<void> {
    if (!this.sinks.length) return;
    const deliver = async () => {
      for (const [index, sink] of this.sinks.entries()) {
        if (this.disabled.has(sink)) continue;
        try {
          await withDeadline(
            () => sink.publish(event),
            { label: `Progress sink[${index}] (${event.type})`, timeoutMs: this.timeoutMs }
          );
        } catch (error) {
          if (error instanceof Error && error.name === "TimeoutError") this.disabled.add(sink);
        }
      }
    };
    if (this.withoutExecutionTimer) await this.withoutExecutionTimer(deliver);
    else await deliver();
  }
}
