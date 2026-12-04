import { withDeadline } from "../deadlines.js";
import { errorToJourneyRunError, type JourneyRunError } from "../errors.js";
import {
  createInvocationGuard,
  ObserverSessionIntegrityError,
  type InvocationGuard
} from "./invocation-guard.js";
import type { ObserverQuarantine } from "./quarantine.js";

export type NamedObserver = { readonly name?: string };

/** The run's observation policy, shared by every hook of one run; the runner owns it. */
export type ObserverDispatchPolicy = Readonly<{
  /** External cancellation signal (never the functional execution budget). */
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Run-scoped: quarantined observers are skipped, and abandoned ones are quarantined. */
  quarantine?: ObserverQuarantine;
  reportError?: (error: JourneyRunError) => void;
  /** Report unsafe session work even if outer functional cancellation has stopped awaiting this invocation. */
  reportSessionIntegrityError?: (error: JourneyRunError) => void;
  /** Runs observation outside the functional execution budget clock. */
  withoutExecutionTimer?: <T>(work: () => Promise<T> | T) => Promise<T>;
}>;

export type ObserverDispatchOptions = ObserverDispatchPolicy & Readonly<{ hook: string }>;

/**
 * Notify every active observer in registration order without letting an observer crash or hang
 * consume the functional execution budget or suppress later observers.
 *
 * Every invocation revokes its guard before returning. An invocation abandoned while running
 * (timeout or cancellation) quarantines its observer for the run; any completion with outstanding
 * commands also quarantines it and stops execution with `ObserverSessionIntegrityError`.
 */
export async function dispatchObservers<O extends NamedObserver>(
  observers: readonly O[],
  invoke: (observer: O, guard: InvocationGuard) => Promise<void> | void,
  options: ObserverDispatchOptions
): Promise<void> {
  const run = async () => {
    for (const [index, observer] of observers.entries()) {
      if (options.quarantine?.has(observer)) continue;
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
  const invocation = trackInvocation();
  let completion = new Error(`${label} completed`);
  try {
    await withDeadline(
      () => invocation.start(() => invoke(observer, guard)),
      { label, timeoutMs: options.timeoutMs, signal: options.signal }
    );
  } catch (error) {
    const failure = errorToJourneyRunError(error);
    completion = new Error(`${failure.name}: ${failure.message}`, { cause: error });
    if (invocation.running) {
      guard.revoke(error instanceof Error ? error : completion);
      options.quarantine?.add(observer, invocation.settlement);
    }
    if (options.signal?.aborted) throw error;
    options.reportError?.(observerHookError(label, error));
  } finally {
    guard.revoke(completion);
    try {
      await assertSessionClean(guard, label, completion, (error) => {
        options.quarantine?.add(observer, invocation.settlement);
        options.reportSessionIntegrityError?.(errorToJourneyRunError(error));
      });
    } finally { guard.dispose(); }
  }
}

/** Whether a call is still running once the dispatcher stops awaiting it, and when it settles. */
function trackInvocation() {
  let running = false;
  let settlement: Promise<unknown> = Promise.resolve();
  return {
    get running() { return running; },
    get settlement() { return settlement; },
    start<T>(call: () => Promise<T> | T): Promise<T> | T {
      running = true;
      try {
        const result = call();
        settlement = Promise.resolve(result).then(() => { running = false; }, () => { running = false; });
        return result;
      } catch (error) {
        running = false;
        throw error;
      }
    }
  };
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
