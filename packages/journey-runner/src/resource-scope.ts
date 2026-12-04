import { abortable, withDeadline } from "./deadlines.js";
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

export type ResourceScopeOptions = Readonly<{
  /** Functional cancellation: stops `run` and `acquire` waits; disposal is never cancelled. */
  signal?: AbortSignal;
  /** Deadline of each disposal step. */
  cleanupTimeoutMs?: number;
  /** Runs the scope's disposal, for example outside a functional budget. */
  runCleanup?: <T>(cleanup: () => Promise<T>) => Promise<T>;
}>;

export type ResourceScopeSettlement<T> = Readonly<{
  value: T;
  cleanupErrors: readonly JourneyRunError[];
  /** Unknown after a failed or timed-out disposal, abandoned work, or unconfirmed disposal. */
  disposition: ResourceDisposition;
}>;

/**
 * Run `body` with a resource scope, then dispose everything it registered, in reverse order, each step
 * bounded by `cleanupTimeoutMs`. A step that outlives its window keeps running and still disposes a late
 * resource, but the disposition stays unknown. If `body` throws, the scope still closes and the error is
 * rethrown, together with any cleanup failure.
 */
export async function withResourceScope<T>(
  options: ResourceScopeOptions,
  body: (scope: ResourceScope) => Promise<T>
): Promise<ResourceScopeSettlement<T>> {
  const scope = openScope(options);
  const result = await body(scope.owner).then((value) => ({ value }), (error: unknown) => ({ error }));
  const cleanupErrors = await closeScope(scope, options);
  if ("error" in result) throw withCleanupErrors(result.error, cleanupErrors);
  return Object.freeze({ value: result.value, cleanupErrors: Object.freeze(cleanupErrors), disposition: scope.disposition(cleanupErrors) });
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
  const result = await body(scope.owner).then((value) => ({ value }), (error: unknown) => ({ error }));
  if (!("error" in result)) {
    scope.handOver();
    return result.value;
  }
  throw withCleanupErrors(result.error, await closeScope(scope, options));
}

type OpenScope = ReturnType<typeof openScope>;

function closeScope(scope: OpenScope, options: ResourceScopeOptions): Promise<JourneyRunError[]> {
  const runCleanup = options.runCleanup ?? ((cleanup) => cleanup());
  return runCleanup(scope.close);
}

function openScope(options: ResourceScopeOptions) {
  const { signal, cleanupTimeoutMs } = options;
  const disposals: { label: string; dispose: Dispose }[] = [];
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
      const allocation = Promise.resolve().then(allocate);
      disposals.push({ label, dispose: () => allocation.then(dispose, () => {}) });
      return abortable(() => allocation, signal);
    },
    defer(label: string, dispose: Dispose) {
      if (!closing) { disposals.push({ label, dispose }); return; }
      // Only abandoned work registers after close begins: compensate now, and never call it released.
      uncertain.push({ name: "LateResourceError", message: `${label} was registered after its resource scope closed` });
      void withDeadline(dispose, { label, timeoutMs: cleanupTimeoutMs }).catch(() => {});
    },
    unconfirmed(error: JourneyRunError) { uncertain.push(error); },
    async run<R>(label: string, work: () => Promise<R> | R): Promise<R> {
      assertOpen(label);
      let running = false;
      const tracked = async () => {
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
      for (const { label, dispose } of [...disposals].reverse()) {
        try { await withDeadline(dispose, { label, timeoutMs: cleanupTimeoutMs }); }
        catch (error) { errors.push(Object.freeze(errorToJourneyRunError(error))); }
      }
      return errors;
    },
    handOver(): void {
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
