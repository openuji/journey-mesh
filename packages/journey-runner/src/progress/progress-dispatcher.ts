import { withDeadline } from "../deadlines.js";
import type {
  JourneyProgressEvent,
  JourneyProgressSink
} from "./contracts.js";

export const defaultProgressTimeoutMs = 5_000;

/**
 * Sinks are awaited in registration order under a bounded per-sink deadline.
 * Progress is best-effort, so sink failures and timeouts are ignored.
 */
export class JourneyProgressDispatcher {
  constructor(
    private readonly sinks: readonly JourneyProgressSink[],
    private readonly timeoutMs: number = defaultProgressTimeoutMs
  ) {}

  async publish(event: JourneyProgressEvent): Promise<void> {
    for (const [index, sink] of this.sinks.entries()) {
      try {
        await withDeadline(
          () => sink.publish(event),
          { label: `Progress sink[${index}] (${event.type})`, timeoutMs: this.timeoutMs }
        );
      } catch {
        // Progress is best-effort.
      }
    }
  }
}
