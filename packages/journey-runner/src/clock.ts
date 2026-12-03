import { timeoutError } from "./deadlines.js";

export type FunctionalBudgetOptions = Readonly<{
  timeoutMs?: number;
  label?: string;
  externalSignal?: AbortSignal;
}>;

export type FunctionalBudget = Readonly<{
  /** Functional cancellation signal: fires on external abort or functional budget exhaustion. */
  readonly signal?: AbortSignal;
  /** Runs work outside the functional budget clock while keeping external cancellation active. */
  withoutBudget<T>(work: () => Promise<T> | T): Promise<T>;
  /** Stops the functional budget timer permanently without aborting (call once functional work ends). */
  stop(): void;
}>;

/**
 * Tracks a pausable wall-clock budget for functional execution separately from observation
 * and progress delivery, while always honoring external cancellation (including an
 * already-aborted external signal).
 */
export function createFunctionalBudget(options: FunctionalBudgetOptions = {}): FunctionalBudget {
  const { timeoutMs, label = "Journey execution", externalSignal } = options;
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    throw new Error(`${label} timeout must be a positive number`);
  }
  const hasTimers = timeoutMs !== undefined
    && typeof globalThis.setTimeout === "function"
    && typeof globalThis.AbortController === "function";
  if (!hasTimers) {
    return Object.freeze({
      signal: externalSignal,
      async withoutBudget<T>(work: () => Promise<T> | T): Promise<T> { return await work(); },
      stop() {}
    });
  }

  const controller = new globalThis.AbortController();
  let remainingMs = timeoutMs;
  let startedAt: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pauseDepth = 0;
  let stopped = false;

  const clearTimer = () => {
    if (timer !== undefined) {
      globalThis.clearTimeout(timer);
      timer = undefined;
    }
    startedAt = undefined;
  };

  const abortWith = (reason: unknown) => {
    if (stopped) return;
    stopped = true;
    clearTimer();
    externalSignal?.removeEventListener("abort", onExternalAbort);
    controller.abort(reason);
  };

  const onExternalAbort = () => abortWith(externalSignal?.reason ?? new Error("Journey cancelled"));

  const schedule = () => {
    if (stopped || pauseDepth > 0 || timer !== undefined) return;
    if (remainingMs <= 0) {
      abortWith(timeoutError(label, timeoutMs));
      return;
    }
    startedAt = Date.now();
    timer = globalThis.setTimeout(() => abortWith(timeoutError(label, timeoutMs)), remainingMs);
  };

  const pause = () => {
    if (stopped) return;
    pauseDepth++;
    if (pauseDepth === 1 && startedAt !== undefined) {
      remainingMs = Math.max(0, remainingMs - (Date.now() - startedAt));
      clearTimer();
    }
  };

  const resume = () => {
    if (stopped || pauseDepth === 0) return;
    pauseDepth--;
    if (pauseDepth === 0) schedule();
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimer();
    externalSignal?.removeEventListener("abort", onExternalAbort);
  };

  if (externalSignal?.aborted) {
    onExternalAbort();
  } else {
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
    schedule();
  }

  return Object.freeze({
    signal: controller.signal,
    async withoutBudget<T>(work: () => Promise<T> | T): Promise<T> {
      pause();
      try { return await work(); }
      finally { resume(); }
    },
    stop
  });
}
