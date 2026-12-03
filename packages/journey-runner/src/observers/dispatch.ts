import { withDeadline } from "../deadlines.js";
import { errorToJourneyRunError, type JourneyRunError } from "../errors.js";
import {
  createInvocationGuard,
  ObserverSessionIntegrityError,
  type InvocationGuard
} from "./invocation-guard.js";

export type NamedObserver = { readonly name?: string };

export type ObserverDispatchOptions = Readonly<{
  hook: string;
  /** External cancellation signal (never the functional execution budget). */
  signal?: AbortSignal;
  timeoutMs?: number;
  reportError?: (error: JourneyRunError) => void;
  /** Preserve integrity failures when outer functional cancellation has already stopped awaiting this invocation. */
  reportSessionIntegrityError?: (error: JourneyRunError) => void;
  /** Runs observation outside the functional execution budget clock. */
  withoutExecutionTimer?: <T>(work: () => Promise<T> | T) => Promise<T>;
  /** Per-execution set of observers disabled after timing out. */
  disabled?: Set<unknown>;
}>;

/**
 * Notify every active observer in registration order without letting an observer crash or hang
 * consume the functional execution budget or suppress later observers.
 *
 * Every invocation revokes its guard before returning. A timeout disables the observer;
 * any completion with outstanding commands stops execution with `ObserverSessionIntegrityError`.
 */
export async function dispatchObservers<O extends NamedObserver>(
  observers: readonly O[],
  invoke: (observer: O, guard: InvocationGuard) => Promise<void> | void,
  options: ObserverDispatchOptions
): Promise<void> {
  const run = async () => {
    for (const [index, observer] of observers.entries()) {
      if (options.disabled?.has(observer)) continue;
      options.signal?.throwIfAborted();
      await dispatchOne(observer, index, invoke, options);
    }
  };
  if (options.withoutExecutionTimer) await options.withoutExecutionTimer(run);
  else await run();
}

async function dispatchOne<O extends NamedObserver>(
  observer: O,
  index: number,
  invoke: (observer: O, guard: InvocationGuard) => Promise<void> | void,
  options: ObserverDispatchOptions
): Promise<void> {
  const label = `${observer.name || `observer[${index}]`} (${options.hook})`;
  const guard = createInvocationGuard(options.signal);
  let completion = new Error(`${label} completed`);
  try {
    await withDeadline(
      () => invoke(observer, guard),
      { label, timeoutMs: options.timeoutMs, signal: options.signal }
    );
  } catch (error) {
    const failure = errorToJourneyRunError(error);
    completion = new Error(`${failure.name}: ${failure.message}`, { cause: error });
    if (options.signal?.aborted) throw error;
    const isTimeout = error instanceof Error && error.name === "TimeoutError";
    if (isTimeout) {
      guard.revoke(error);
      options.disabled?.add(observer);
    }
    options.reportError?.(observerHookError(label, error));
  } finally {
    guard.revoke(completion);
    try {
      await assertSessionClean(guard, label, completion, (error) => {
        options.disabled?.add(observer);
        if (options.signal?.aborted) options.reportSessionIntegrityError?.(errorToJourneyRunError(error));
      });
    } finally { guard.dispose(); }
  }
}

async function assertSessionClean(guard: InvocationGuard, label: string, cause: Error, onUnsafe: (error: ObserverSessionIntegrityError) => void): Promise<void> {
  // Allow synchronously-aborting cooperative commands one microtask turn to settle.
  if (guard.inFlight > 0) await Promise.resolve();
  if (guard.inFlight > 0) {
    const error = new ObserverSessionIntegrityError(
      `Execution stopped because ${label} finished with ${guard.inFlight} active command(s) on the shared session; ${cause.message}`,
      { cause }
    );
    onUnsafe(error);
    throw error;
  }
}

function observerHookError(label: string, error: unknown): JourneyRunError {
  const base = errorToJourneyRunError(error);
  const message = base.message.includes(label) ? base.message : `${label}: ${base.message}`;
  return Object.freeze({ ...base, message });
}
