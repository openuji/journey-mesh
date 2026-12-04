/**
 * The use lock of an ownership record, at `<record>.lock`: one holder at a time, from a start or a reuse until its
 * release ends. Every change to the record happens while the lock is held. A holder whose process no longer runs has
 * freed it; its lock is taken over under the release lock, so two processes never both take it over.
 */
import { processAlive } from "./process-alive.js";
import { createJsonRecord, readJsonRecord, removeOwnership, withReleaseLock } from "./records.js";

type Holder = Readonly<{ pid?: unknown; token?: unknown }>;

const lockPath = (path: string) => `${path}.lock`;
const live = (holder: Holder | undefined): holder is Holder & { pid: number } =>
  Number.isInteger(holder?.pid) && processAlive(holder!.pid as number);
const inUse = (label: string, holder: Holder | undefined, lock: string) =>
  new Error(`${label} is in use by process ${String(holder?.pid)} (lock: ${lock})`);

/** Take the lock of the record at `path` for `token`, which keeps a lock it already holds. A live holder under another token fails. */
async function takeUseLock(path: string, label: string, token: string): Promise<void> {
  const lock = lockPath(path);
  const holder = Object.freeze({ pid: process.pid, token });
  if (await placed(lock, holder)) return;
  const current = await readJsonRecord<Holder>(lock);
  if (current?.token === token) return;
  if (live(current)) throw inUse(label, current, lock);
  await withReleaseLock(`${path}.release.lock`, { label, token }, async () => {
    const again = await readJsonRecord<Holder>(lock);
    if (again && again.token !== current?.token) throw inUse(label, again, lock);
    await removeOwnership(lock);
    if (!await placed(lock, holder)) throw inUse(label, await readJsonRecord<Holder>(lock), lock);
  });
}

async function placed(lock: string, holder: Holder): Promise<boolean> {
  return createJsonRecord(lock, holder).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") return false;
    throw error;
  });
}

/** Drop the lock of the record at `path` if `token` holds it. */
export async function dropUseLock(path: string, token: string): Promise<void> {
  if ((await readJsonRecord<Holder>(lockPath(path)))?.token === token) await removeOwnership(lockPath(path));
}

/** `work` while `token` holds the lock; the lock is dropped when `work` ends, also when it fails. */
export async function withUseLock<T>(path: string, label: string, token: string, work: () => Promise<T>): Promise<T> {
  await takeUseLock(path, label, token);
  try { return await work(); }
  finally { await dropUseLock(path, token); }
}

/** `work` while `token` holds the lock. The lock stays held when `work` succeeds, until a release drops it, and is dropped when it fails. */
export async function holdUseLock<T>(path: string, label: string, token: string, work: () => Promise<T>): Promise<T> {
  await takeUseLock(path, label, token);
  return work().catch(async (error: unknown) => {
    await dropUseLock(path, token).catch((cleanup: unknown) => {
      throw new AggregateError([error, cleanup], `${label} start failed, and its use lock could not be dropped`);
    });
    throw error;
  });
}
