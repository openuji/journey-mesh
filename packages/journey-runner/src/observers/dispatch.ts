import { withDeadline } from "../deadlines.js";
import { errorToJourneyRunError, type JourneyRunError } from "../errors.js";

export type NamedObserver = { readonly name?: string };

export type ObserverDispatchOptions = Readonly<{
  hook: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  reportError?: (error: JourneyRunError) => void;
}>;

/**
 * Notify every observer in registration order without letting an observer crash or hang
 * abort functional execution or suppress later observers. Cancellation still propagates.
 */
export async function dispatchObservers<O extends NamedObserver>(
  observers: readonly O[],
  invoke: (observer: O, signal?: AbortSignal) => Promise<void> | void,
  options: ObserverDispatchOptions
): Promise<void> {
  for (const [index, observer] of observers.entries()) {
    options.signal?.throwIfAborted();
    const label = `${observer.name || `observer[${index}]`} (${options.hook})`;
    try {
      await withDeadline(
        (signal) => invoke(observer, signal),
        { label, timeoutMs: options.timeoutMs, signal: options.signal }
      );
    } catch (error) {
      if (options.signal?.aborted) throw error;
      options.reportError?.(observerHookError(label, error));
    }
  }
}

function observerHookError(label: string, error: unknown): JourneyRunError {
  const base = errorToJourneyRunError(error);
  const message = base.message.includes(label) ? base.message : `${label}: ${base.message}`;
  return Object.freeze({ ...base, message });
}
