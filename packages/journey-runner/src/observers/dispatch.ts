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
  /** Runs observation outside the functional execution budget clock. */
  withoutExecutionTimer?: <T>(work: () => Promise<T> | T) => Promise<T>;
  /** Per-execution set of observers disabled after timing out. */
  disabled?: Set<unknown>;
}>;

/**
 * Notify every active observer in registration order without letting an observer crash or hang
 * consume the functional execution budget or suppress later observers.
 *
 * Each invocation receives a revocable `InvocationGuard`. On timeout, the guard is revoked,
 * the observer is disabled for the rest of the execution, and—if an uncooperative command is
 * still actively occupying the shared automation session (`guard.inFlight > 0`)—execution is
 * stopped with `ObserverSessionIntegrityError`.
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
  try {
    await withDeadline(
      () => invoke(observer, guard),
      { label, timeoutMs: options.timeoutMs, signal: options.signal }
    );
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const isTimeout = error instanceof Error && error.name === "TimeoutError";
    if (isTimeout) {
      guard.revoke(error);
      options.disabled?.add(observer);
    }
    options.reportError?.(observerHookError(label, error));
    if (isTimeout) await assertSessionClean(guard, label, error);
  } finally {
    if (!guard.revoked) guard.revoke(new Error(`${label} completed`));
    guard.dispose();
  }
}

async function assertSessionClean(guard: InvocationGuard, label: string, cause: Error): Promise<void> {
  // Allow synchronously-aborting cooperative commands one microtask turn to settle.
  if (guard.inFlight > 0) await Promise.resolve();
  if (guard.inFlight > 0) {
    throw new ObserverSessionIntegrityError(
      `Execution stopped because ${label} timed out with ${guard.inFlight} active command(s) on the shared session`,
      { cause }
    );
  }
}

function observerHookError(label: string, error: unknown): JourneyRunError {
  const base = errorToJourneyRunError(error);
  const message = base.message.includes(label) ? base.message : `${label}: ${base.message}`;
  return Object.freeze({ ...base, message });
}
