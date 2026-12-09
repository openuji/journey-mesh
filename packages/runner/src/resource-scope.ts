import { createFunctionalBudget } from "./clock.js";
import { abortable, withDeadline } from "./deadlines.js";
import type { JourneyDiagnosticDelivery } from "./diagnostics.js";
import { errorToJourneyRunError, type JourneyRunError } from "./errors.js";
import type { ResourceDisposition } from "./results/contracts.js";
import { releasedResources, unknownResources } from "./results/resource-disposition.js";

type Dispose = (signal?: AbortSignal) => Promise<void> | void;

/** What a component may do with the resources it produces. The scope that owns them disposes them. */
export type ResourceOwner = Readonly<{
  /**
   * Own whatever `allocate` produces from the moment allocation starts: its disposal is registered
   * first, so a resource that arrives after cancellation stopped the wait is still disposed when the
   * scope closes. Never allocates once the scope is closing or cancelled.
   */
  acquire<T>(label: string, allocate: () => Promise<T> | T, dispose: (resource: T) => Promise<void> | void): Promise<T>;
  /** Register a disposal step. Steps run once, in reverse registration order, each in its own cleanup window. */
  defer(label: string, dispose: Dispose): void;
  /** Disposal of something this scope owns cannot be confirmed; the scope's disposition becomes unknown. */
  unconfirmed(error: JourneyRunError): void;
}>;

/** The owner's view plus the functional work that cancellation may abandon. */
export type ResourceScope = ResourceOwner & Readonly<{
  /** Cancellation stops the wait, never the work: work still running then leaves disposition unknown. */
  run<T>(label: string, work: () => Promise<T> | T): Promise<T>;
}>;

export type LateCompensationFailure = Readonly<{
  label: string;
  error: JourneyRunError;
}>;

export type ResourceScopeOptions = Readonly<{
  /** Functional cancellation: stops `run` and `acquire` waits; disposal is never cancelled. */
  signal?: AbortSignal;
  /** Deadline of each disposal step. */
  cleanupTimeoutMs?: number;
  /** Runs the scope's disposal, for example outside a functional budget. */
  runCleanup?: <T>(cleanup: () => Promise<T>) => Promise<T>;
  /** Pauses a disposal step's window while awaited diagnostics are delivered. */
  diagnosticDelivery?: JourneyDiagnosticDelivery;
  /**
   * Observes failures (throws or timeouts) of compensation that runs after scope closing began or
   * after a disposal window already expired. Never mutates the returned settlement snapshot.
   */
  onLateCompensationError?: (failure: LateCompensationFailure) => void;
}>;

/** How the body ended, next to what its disposal confirmed. A failed body never hides the disposition. */
export type ResourceScopeSettlement<T> = Readonly<{
  cleanupErrors: readonly JourneyRunError[];
  /** Unknown after a failed or timed-out disposal, abandoned work, or unconfirmed disposal. */
  disposition: ResourceDisposition;
}> & (Readonly<{ kind: "completed"; value: T }> | Readonly<{ kind: "failed"; error: unknown }>);

/**
 * Run `body` with a resource scope, then dispose everything it registered, in reverse order, each step
 * bounded by `cleanupTimeoutMs`. A step that outlives its window keeps running and still disposes a late
 * resource, but the disposition stays unknown. If `body` throws, the scope still closes and the failure
 * is returned with the disposition, so a caller cannot mistake unconfirmed disposal for a release.
 */
export async function withResourceScope<T>(
  options: ResourceScopeOptions,
  body: (scope: ResourceScope) => Promise<T>
): Promise<ResourceScopeSettlement<T>> {
  const scope = openScope(options);
  const result = await settle(() => body(scope.owner));
  const cleanupErrors = Object.freeze(await closeScope(scope, options));
  const disposition = scope.disposition(cleanupErrors);
  return Object.freeze("error" in result
    ? { kind: "failed" as const, error: result.error, cleanupErrors, disposition }
    : { kind: "completed" as const, value: result.value, cleanupErrors, disposition });
}

/**
 * Run `body` with a resource scope that disposes only when `body` fails: what it acquired is then
 * disposed as `withResourceScope` disposes it, and the failure is rethrown together with any cleanup
 * failure. On success, ownership of everything acquired passes to the caller and the scope accepts
 * nothing more.
 */
export async function withAcquisitionScope<T>(
  options: ResourceScopeOptions,
  body: (owner: ResourceOwner) => Promise<T>
): Promise<T> {
  const scope = openScope(options);
  const result = await settle(async () => {
    const value = await body(scope.owner);
    scope.handOver();
    return value;
  });
  if (!("error" in result)) return result.value;
  throw withCleanupErrors(result.error, await closeScope(scope, options));
}

type OpenScope = ReturnType<typeof openScope>;
type DisposalStep = Readonly<{ label: string; dispose: Dispose }>;

function settle<T>(work: () => Promise<T> | T): Promise<{ value: T } | { error: unknown }> {
  return Promise.resolve().then(work).then((value) => ({ value }), (error: unknown) => ({ error }));
}

function closeScope(scope: OpenScope, options: ResourceScopeOptions): Promise<JourneyRunError[]> {
  const runCleanup = options.runCleanup ?? ((cleanup) => cleanup());
  return runCleanup(scope.close);
}

async function disposeWithin(step: DisposalStep, options: ResourceScopeOptions): Promise<void> {
  const window = createFunctionalBudget({ timeoutMs: options.cleanupTimeoutMs, label: step.label });
  const run = () => abortable(() => step.dispose(window.signal), window.signal);
  try {
    await (options.diagnosticDelivery
      ? options.diagnosticDelivery.duringExecution(window.withoutBudget, run)
      : run());
  } finally {
    window.stop();
  }
}

function reportLateCompensation(
  onError: ResourceScopeOptions["onLateCompensationError"],
  label: string,
  error: unknown
): void {
  if (!onError) return;
  const failure: LateCompensationFailure = Object.freeze({ label, error: Object.freeze(errorToJourneyRunError(error)) });
  try { onError(failure); } catch { /* diagnostic hook must never mask compensation */ }
}

async function disposeAcquired<R>(
  label: string,
  resource: R,
  dispose: (resource: R) => Promise<void> | void,
  disposeSignal: AbortSignal | undefined,
  options: ResourceScopeOptions
): Promise<void> {
  if (disposeSignal?.aborted) {
    try { await withDeadline(() => dispose(resource), { label, timeoutMs: options.cleanupTimeoutMs }); }
    catch (error) { reportLateCompensation(options.onLateCompensationError, label, error); }
    return;
  }
  try {
    await dispose(resource);
  } catch (error) {
    if (disposeSignal?.aborted) {
      reportLateCompensation(options.onLateCompensationError, label, error);
      return;
    }
    throw error;
  }
}

function openScope(options: ResourceScopeOptions) {
  const { signal, cleanupTimeoutMs, onLateCompensationError } = options;
  const disposals: DisposalStep[] = [];
  const pending = new Set<{ label: string }>();
  const abandoned = new Set<string>();
  const uncertain: JourneyRunError[] = [];
  let closing = false;

  const assertOpen = (label: string) => {
    if (closing) throw new Error(`${label}: its resource scope is closed`);
    signal?.throwIfAborted();
  };
  const owner: ResourceScope = Object.freeze({
    async acquire<R>(label: string, allocate: () => Promise<R> | R, dispose: (resource: R) => Promise<void> | void): Promise<R> {
      assertOpen(label);
      const entry = { label };
      pending.add(entry);
      let settled = false;
      let started = false;
      let abandonedWait = false;
      const allocation = Promise.resolve().then(() => {
        assertOpen(label);
        started = true;
        return allocate();
      });
      const finish = () => {
        settled = true;
        pending.delete(entry);
      };
      allocation.then(finish, finish);
      disposals.push({
        label,
        dispose: (disposeSignal) => allocation.then(
          (resource) => disposeAcquired(label, resource, dispose, disposeSignal, options),
          (error: unknown) => {
            if (!abandonedWait || !started) return;
            const cause = errorToJourneyRunError(error);
            const lateError = Object.freeze({
              name: "LateAcquisitionError",
              message: `${label} rejected after cancellation abandoned its wait: ${cause.message}`
            });
            uncertain.push(lateError);
            if (disposeSignal?.aborted) reportLateCompensation(onLateCompensationError, label, lateError);
          }
        )
      });
      return abortable(() => allocation, signal).catch((error: unknown) => {
        if (!settled) abandonedWait = true;
        throw error;
      });
    },
    defer(label: string, dispose: Dispose) {
      if (!closing) { disposals.push({ label, dispose }); return; }
      // Only abandoned work registers after close begins: compensate now, and never call it released.
      uncertain.push({ name: "LateResourceError", message: `${label} was registered after its resource scope closed` });
      void withDeadline(dispose, { label, timeoutMs: cleanupTimeoutMs }).catch((error: unknown) => {
        reportLateCompensation(onLateCompensationError, label, error);
      });
    },
    unconfirmed(error: JourneyRunError) { uncertain.push(error); },
    async run<R>(label: string, work: () => Promise<R> | R): Promise<R> {
      assertOpen(label);
      let running = false;
      const tracked = async () => {
        assertOpen(label);
        running = true;
        try { return await work(); } finally { running = false; }
      };
      return abortable(tracked, signal).catch((error: unknown) => {
        if (running) abandoned.add(label);
        throw error;
      });
    }
  });

  return {
    owner,
    async close(): Promise<JourneyRunError[]> {
      closing = true;
      const errors: JourneyRunError[] = [];
      for (const step of [...disposals].reverse()) {
        try { await disposeWithin(step, options); }
        catch (error) { errors.push(Object.freeze(errorToJourneyRunError(error))); }
      }
      return errors;
    },
    handOver(): void {
      if (pending.size) {
        const labels = [...pending].map((entry) => entry.label).join(", ");
        throw new Error(`Ownership cannot pass while acquisitions are pending: ${labels}`);
      }
      signal?.throwIfAborted();
      closing = true;
      disposals.length = 0;
    },
    disposition(cleanupErrors: readonly JourneyRunError[]): ResourceDisposition {
      const abandonedErrors: JourneyRunError[] = abandoned.size ? [{
        name: "AbandonedExecutionWorkError",
        message: `Resource disposal is unknown after cancellation abandoned: ${[...abandoned].join(", ")}`
      }] : [];
      const errors = [...cleanupErrors, ...uncertain, ...abandonedErrors];
      return errors.length ? unknownResources(errors) : releasedResources;
    }
  };
}

function withCleanupErrors(error: unknown, cleanupErrors: readonly JourneyRunError[]): unknown {
  if (!cleanupErrors.length) return error;
  const message = [errorToJourneyRunError(error), ...cleanupErrors].map((item) => item.message).join("; cleanup failed: ");
  return new AggregateError([error, ...cleanupErrors], message);
}
