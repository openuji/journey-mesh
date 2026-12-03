export class ObservationRevokedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ObservationRevokedError";
  }
}

export class ObserverSessionIntegrityError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ObserverSessionIntegrityError";
  }
}

export type InvocationGuard = Readonly<{
  readonly signal?: AbortSignal;
  readonly revoked: boolean;
  readonly inFlight: number;
  assertActive(operation: string): void;
  track<T>(promise: PromiseLike<T>): Promise<T>;
  revoke(reason: Error): void;
  dispose(): void;
}>;

/**
 * Per-invocation revocation and in-flight command tracker for observation capabilities.
 * Revoking blocks all subsequent calls and signals cooperative observers via `signal`,
 * while `inFlight` reveals whether an uncooperative underlying command is still running.
 */
export function createInvocationGuard(parentSignal?: AbortSignal): InvocationGuard {
  let revoked = false;
  let revokeReason: Error | undefined;
  let inFlight = 0;
  const Controller = globalThis.AbortController;
  const controller = typeof Controller === "function" ? new Controller() : undefined;

  const revoke = (reason: Error) => {
    if (revoked) return;
    revoked = true;
    revokeReason = reason;
    parentSignal?.removeEventListener("abort", onParentAbort);
    controller?.abort(reason);
  };

  const onParentAbort = () => {
    const raw = parentSignal?.reason;
    revoke(raw instanceof Error ? raw : new Error(raw === undefined ? "Journey cancelled" : String(raw)));
  };

  if (parentSignal?.aborted) onParentAbort();
  else parentSignal?.addEventListener("abort", onParentAbort, { once: true });

  return Object.freeze({
    get signal() { return controller?.signal ?? parentSignal; },
    get revoked() { return revoked; },
    get inFlight() { return inFlight; },
    assertActive(operation: string) {
      if (revoked) {
        throw new ObservationRevokedError(
          `Observation capability revoked during ${operation}: ${revokeReason?.message ?? "timed out"}`,
          { cause: revokeReason }
        );
      }
    },
    track<T>(promise: PromiseLike<T>): Promise<T> {
      inFlight++;
      const tracked = Promise.resolve(promise).finally(() => { inFlight--; });
      // The capability owner observes settlement even if a plugin forgets to await the command.
      void tracked.catch(() => {});
      return tracked;
    },
    revoke,
    dispose() {
      parentSignal?.removeEventListener("abort", onParentAbort);
    }
  });
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return value !== null && (typeof value === "object" || typeof value === "function")
    && typeof (value as PromiseLike<unknown>).then === "function";
}

export type GuardObjectOptions = Readonly<{
  /** Synchronous methods whose returned object handles should also be guarded by the same guard. */
  childMethods?: ReadonlySet<string>;
}>;

/**
 * Wraps an automation handle (e.g. Playwright Page/Locator) so every method call checks
 * revocation synchronously and tracks returned promises in `guard.inFlight`, while preserving
 * the underlying `this` receiver for private fields.
 */
export function guardObject<T extends object>(target: T, guard: InvocationGuard, options: GuardObjectOptions = {}): T {
  const childMethods = options.childMethods;
  return new Proxy(target, {
    get(obj, prop) {
      const value = Reflect.get(obj, prop, obj);
      if (typeof value !== "function") return value;
      const name = String(prop);
      return (...args: unknown[]) => {
        guard.assertActive(name);
        const result = (value as (...input: unknown[]) => unknown).apply(obj, args);
        if (isPromiseLike(result)) return guard.track(result);
        if (childMethods?.has(name) && result !== null && typeof result === "object") {
          return guardObject(result as object, guard, options);
        }
        return result;
      };
    }
  });
}
