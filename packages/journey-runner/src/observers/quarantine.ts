/**
 * Observer instances whose invocation was abandoned (timed out or cancelled while running) or left
 * automation commands active. A quarantined instance is never invoked again during the run, which is
 * its lifetime, so an abandoned callback can never overlap a later one. Its state is stable only once
 * every abandoned invocation has settled.
 */
export type ObserverQuarantine = Readonly<{
  has(observer: unknown): boolean;
  /** Record an invocation the dispatcher stopped awaiting or could not confirm. */
  add(observer: unknown, invocation: PromiseLike<unknown>): void;
  /** Settles once every recorded invocation of `observer` has settled. Unbounded: callers bound the wait. */
  settled(observer: unknown): Promise<void>;
}>;

/** One quarantine per run: observers are fresh runtime instances for every run. */
export function createObserverQuarantine(): ObserverQuarantine {
  const invocations = new Map<unknown, PromiseLike<unknown>[]>();
  return Object.freeze({
    has: (observer: unknown) => invocations.has(observer),
    add(observer: unknown, invocation: PromiseLike<unknown>) {
      invocations.set(observer, [...invocations.get(observer) ?? [], invocation]);
    },
    async settled(observer: unknown) {
      await Promise.allSettled(invocations.get(observer) ?? []);
    }
  });
}
