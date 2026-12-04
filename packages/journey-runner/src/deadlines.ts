export type DeadlineOptions = Readonly<{
  timeoutMs?: number;
  label: string;
  signal?: AbortSignal;
}>;

/** The longest delay `setTimeout` honours; larger delays fire immediately. */
export const maxTimeoutMs = 2_147_483_647;

export function timeoutError(label: string, timeoutMs: number): Error {
  const error = new Error(`${label} exceeded its ${timeoutMs}ms timeout`);
  error.name = "TimeoutError";
  return error;
}

/** Reject a deadline that is not a positive number a timer can represent. */
export function assertTimeoutMs(timeoutMs: number | undefined, label: string): void {
  if (timeoutMs === undefined) return;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > maxTimeoutMs) {
    throw new Error(`${label} timeout must be a positive number up to ${maxTimeoutMs}ms`);
  }
}

/** Observe cooperative cancellation; the abort listener lives exactly as long as the returned promise. */
export async function abortable<T>(work: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (!signal) return work();
  const pending = Promise.resolve().then(() => { signal.throwIfAborted(); return work(); });
  return settleFirst(pending, { signal });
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
  assertTimeoutMs(timeoutMs, label);
  const hasTimer = timeoutMs !== undefined && typeof globalThis.setTimeout === "function";
  if (!hasTimer) return abortable(() => work(signal), signal);

  const Controller = globalThis.AbortController;
  const controller = typeof Controller === "function" ? new Controller() : undefined;
  const pending = work(controller?.signal ?? signal);
  if (!isPromiseLike(pending)) {
    signal?.throwIfAborted();
    return pending;
  }
  return settleFirst(pending, { timer: { timeoutMs, label }, signal, controller });
}

type SettleOptions = Readonly<{
  timer?: Readonly<{ timeoutMs: number; label: string }>;
  signal?: AbortSignal;
  controller?: AbortController;
}>;

/**
 * Settle with whichever comes first: the pending work, the timer, or the signal. Every listener
 * and timer is released when the returned promise settles, not when the work does.
 */
function settleFirst<T>(pending: PromiseLike<T>, options: SettleOptions): Promise<T> {
  const { timer, signal, controller } = options;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let handle: ReturnType<typeof setTimeout> | undefined;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      if (handle !== undefined) globalThis.clearTimeout(handle);
      signal?.removeEventListener("abort", onAbort);
      action();
    };
    const stop = (reason: unknown) => {
      controller?.abort(reason);
      finish(() => reject(reason));
    };
    const onAbort = () => stop(signal?.reason ?? new Error("Journey cancelled"));
    Promise.resolve(pending).then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    );
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timer) handle = globalThis.setTimeout(() => stop(timeoutError(timer.label, timer.timeoutMs)), timer.timeoutMs);
  });
}

function isPromiseLike<T>(value: Promise<T> | T): value is Promise<T> {
  return value !== null && (typeof value === "object" || typeof value === "function")
    && typeof (value as PromiseLike<T>).then === "function";
}
