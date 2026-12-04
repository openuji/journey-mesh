import { abortable } from "../deadlines.js";
import { releasedResources, unknownResources } from "../results/resource-disposition.js";
import type { JourneyRunError } from "../errors.js";
import type { ResourceDisposition } from "../results/contracts.js";

/** Cancellation cannot confirm termination or compensation of resource-producing work. */
export function executionWork(signal?: AbortSignal) {
  const abandoned = new Set<string>();
  const uncertain: JourneyRunError[] = [];
  return {
    /** Work still running when cancellation stops the wait is abandoned, not terminated. */
    run<T>(label: string, work: () => Promise<T> | T): Promise<T> {
      let running = false;
      const tracked = async () => {
        running = true;
        try { return await work(); } finally { running = false; }
      };
      return abortable(tracked, signal).catch((error: unknown) => {
        if (running) abandoned.add(label);
        throw error;
      });
    },
    unconfirmed(error: JourneyRunError) { uncertain.push(error); },
    disposition(): ResourceDisposition {
      if (!abandoned.size && !uncertain.length) return releasedResources;
      const abandonedErrors: JourneyRunError[] = abandoned.size ? [{
        name: "AbandonedExecutionWorkError",
        message: `Resource disposal is unknown after cancellation abandoned: ${[...abandoned].join(", ")}`
      }] : [];
      return unknownResources([...uncertain, ...abandonedErrors]);
    }
  };
}
