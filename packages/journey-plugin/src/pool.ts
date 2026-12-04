import { releaseOnce } from "./release-once.js";
import { withDeadline } from "@openuji/journey-runner";
import type { ServiceAcquisition, ServiceBinding } from "./plugins.js";

/** Each acquired member stays private to this invocation, including during partial startup. */
export async function acquirePool<T, R>(targets: Readonly<Record<string, T>>,
  acquire: (name: string, target: T) => Promise<R>, dispose: (resource: R) => Promise<void>,
  bind: (resources: Readonly<Record<string, R>>) => ServiceBinding, cleanupTimeoutMs: number
): Promise<ServiceAcquisition> {
  const members: [string, R][] = [];
  const release = releaseOnce(async () => {
    const errors: unknown[] = [];
    for (const [name, resource] of members.slice().reverse()) {
      try { await withDeadline(() => dispose(resource), { label: name, timeoutMs: cleanupTimeoutMs }); }
      catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, `Device cleanup failed: ${errors.map(String).join(", ")}`);
  });
  try {
    for (const [name, target] of Object.entries(targets)) members.push([name, await acquire(name, target)]);
    return { ...bind(Object.fromEntries(members)), release };
  } catch (error) {
    try { await release(); } catch (cleanup) { throw new AggregateError([error, cleanup], `${error}; ${cleanup}`); }
    throw error;
  }
}
