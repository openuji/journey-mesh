import { abortable } from "../deadlines.js";
import { releasedResources, unknownResources } from "../results/resource-disposition.js";
import type { JourneyRunError } from "../errors.js";
import type { ResourceDisposition } from "../results/contracts.js";

/** Cancellation cannot confirm termination or compensation of resource-producing work. */
export function executionWork(signal?: AbortSignal) {
  const abandoned = new Set<string>();
  const uncertain: JourneyRunError[] = [];
  return {
    run<T>(label: string, work: () => Promise<T> | T): Promise<T> {
      return abortable(() => {
        const pending = Promise.resolve().then(() => { signal?.throwIfAborted(); return work(); });
        const onAbort = () => { abandoned.add(label); };
        signal?.addEventListener("abort", onAbort, { once: true });
        return pending.finally(() => signal?.removeEventListener("abort", onAbort));
      }, signal);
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
