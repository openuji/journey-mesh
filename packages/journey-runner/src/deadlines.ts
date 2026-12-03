export type DeadlineOptions = Readonly<{
  timeoutMs?: number;
  label: string;
  signal?: AbortSignal;
}>;

export function timeoutError(label: string, timeoutMs: number): Error {
  const error = new Error(`${label} exceeded its ${timeoutMs}ms timeout`);
  error.name = "TimeoutError";
  return error;
}

/** Observe cooperative cancellation without leaking abort listeners or unhandled work. */
export async function abortable<T>(work: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (!signal) return work();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("Journey cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(() => { signal.throwIfAborted(); return work(); }).then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * Bound an operation by an explicit wall-clock deadline (and optional cancellation signal).
 * A timed-out callback is abandoned and its late settlement is suppressed; callers must not
 * assume an uncooperative promise has terminated.
 */
export async function withDeadline<T>(
  work: (signal?: AbortSignal) => Promise<T> | T,
  options: DeadlineOptions
): Promise<T> {
  const { timeoutMs, label, signal } = options;
  signal?.throwIfAborted();
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw new Error(`${label} timeout must be a positive number`);
  }
  const hasTimer = timeoutMs !== undefined && typeof globalThis.setTimeout === "function";
  if (!hasTimer) return abortable(() => work(signal), signal);

  const Controller = globalThis.AbortController;
  const controller = typeof Controller === "function" ? new Controller() : undefined;
  const pending = work(controller?.signal ?? signal);
  if (!isPromiseLike(pending)) {
    signal?.throwIfAborted();
    return pending;
  }
  return awaitDeadline(pending, { timeoutMs, label, signal, controller });
}

function awaitDeadline<T>(
  pending: PromiseLike<T>,
  options: Readonly<{ timeoutMs: number; label: string; signal?: AbortSignal; controller?: AbortController }>
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      action();
    };
    const onAbort = () => {
      const reason = options.signal?.reason ?? new Error("Journey cancelled");
      options.controller?.abort(reason);
      finish(() => reject(reason));
    };
    const timer = globalThis.setTimeout(() => {
      const error = timeoutError(options.label, options.timeoutMs);
      options.controller?.abort(error);
      finish(() => reject(error));
    }, options.timeoutMs);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) {
      onAbort();
      Promise.resolve(pending).catch(() => {});
      return;
    }
    Promise.resolve(pending).then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    );
  });
}

function isPromiseLike<T>(value: Promise<T> | T): value is Promise<T> {
  return value !== null && (typeof value === "object" || typeof value === "function")
    && typeof (value as PromiseLike<T>).then === "function";
}
