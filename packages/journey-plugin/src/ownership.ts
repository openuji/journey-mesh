/**
 * One ownership protocol for every service that starts something that outlives a run, such as a device pool or a server.
 * The record at `path` names the one acquisition that owns the resource. The record is created exclusively before
 * anything starts, completed only by its claimant, and removed only after a release under the release lock has stopped
 * what it names.
 */
import { randomUUID } from "node:crypto";
import type { StartedService } from "./plugins.js";
import { startedService } from "./started-service.js";
import { createJsonRecord, readJsonRecord, removeOwnership, withReleaseLock, writeJsonRecord } from "./records.js";

/** How a service reads, probes and stops the resource it records. */
export type OwnedResource<R> = Readonly<{
  /** Names the resource in errors, e.g. `Android device pool`. */
  label: string;
  /** The recorded resource, or undefined when the record holds something this service did not write. */
  decode(value: unknown): R | undefined;
  /** Whether each part of the resource (a device, a process) runs. A probe that cannot tell throws. */
  running(resource: R): Promise<readonly boolean[]>;
  /** Stops what the resource names and confirms it, or throws. */
  release(resource: R): Promise<void>;
}>;

/** What a start gives its dependents. It does not depend on who owns the resource. */
export type ServiceOutputs = Readonly<{ outputs: Readonly<Record<string, unknown>>; provenance?: unknown }>;
export type OwnedStart<R> = ServiceOutputs & Readonly<{ resource: R }>;

export type OwnedResourceStart<R> = Readonly<{
  /** The outputs of a resource another acquisition recorded and that runs whole; throws when it does not fit this configuration. */
  borrow(resource: R): Promise<ServiceOutputs>;
  /** Starts the resource; compensates its own partial failures before it throws. */
  acquire(): Promise<OwnedStart<R>>;
}>;

/** A record without `resource` is a claim: its acquisition is still starting the resource. */
type Recorded<R> = Readonly<{ token: string; resource?: R }>;

/**
 * Start a resource under the ownership protocol.
 * - A recorded resource whose parts all run is borrowed. Its record is not touched, and the borrower's release does nothing.
 * - A recorded resource of which no part runs is stale. It is released, and the record is claimed again.
 * - A recorded resource of which only some parts run, or that is still being acquired, fails.
 * - Without a record, the record is claimed exclusively, the resource acquired, and the record completed. The release
 *   then stops what this acquisition recorded, or fails when the record is gone or names another acquisition.
 */
export async function startOwnedResource<R>(path: string, owned: OwnedResource<R>, start: OwnedResourceStart<R>): Promise<StartedService> {
  const recorded = await readOwnership(path, owned);
  const borrowed = recorded && await borrowOrReclaim(path, owned, recorded, start.borrow);
  if (borrowed) return startedService(borrowed.outputs, borrowed.provenance);
  const token = randomUUID();
  await createJsonRecord(path, { token }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    throw new Error(`${owned.label} is already owned by another acquisition (record: ${path}); release it with journey-mesh services down`, { cause: error });
  });
  const acquired = await start.acquire().catch((error: unknown) => abandonClaim(path, owned, token, error));
  await writeJsonRecord(path, { token, resource: acquired.resource })
    .catch((error: unknown) => abandonAcquisition(path, owned, token, acquired.resource, error));
  return startedService(acquired.outputs, acquired.provenance, releaseOnce(async () => {
    if (!await releaseIfOwned(path, owned, token)) throw new Error(`${owned.label} ownership record ${path} is gone; this acquisition's release cannot be confirmed`);
  }));
}

/**
 * An acquisition's release handle: concurrent calls share one attempt, a confirmed release stays confirmed, and a
 * failed attempt can be retried.
 */
export function releaseOnce(release: () => Promise<void>): () => Promise<void> {
  let attempt: Promise<void> | undefined;
  return () => attempt ??= release().catch((error: unknown) => {
    attempt = undefined;
    throw error;
  });
}

/** Explicit shutdown (`journey-mesh services down`): release whatever acquisition the record at `path` names. No record is nothing to release. */
export async function releaseRecorded<R>(path: string, owned: OwnedResource<R>): Promise<void> {
  const recorded = await readOwnership(path, owned);
  if (recorded) await releaseIfOwned(path, owned, recorded.token);
}

async function borrowOrReclaim<R>(
  path: string,
  owned: OwnedResource<R>,
  recorded: Recorded<R>,
  borrow: OwnedResourceStart<R>["borrow"]
): Promise<ServiceOutputs | undefined> {
  const resource = completed(path, owned, recorded);
  const running = await owned.running(resource);
  if (running.length > 0 && running.every(Boolean)) return borrow(resource);
  if (running.some(Boolean)) throw new Error(`${owned.label} recorded in ${path} runs only in part; stop it with journey-mesh services down`);
  await releaseIfOwned(path, owned, recorded.token);
  return undefined;
}

/** Under the release lock, release the record at `path` if `token` still owns it. False when no record remains. */
async function releaseIfOwned<R>(path: string, owned: OwnedResource<R>, token: string): Promise<boolean> {
  return withReleaseLock(`${path}.release.lock`, { label: owned.label, token }, async () => {
    const current = await readOwnership(path, owned);
    if (!current) return false;
    if (current.token !== token) throw new Error(`${owned.label} is now owned by another acquisition; this release cannot be confirmed (record: ${path})`);
    await owned.release(completed(path, owned, current));
    await removeOwnership(path);
    return true;
  });
}

function completed<R>(path: string, owned: OwnedResource<R>, recorded: Recorded<R>): R {
  if (recorded.resource === undefined) throw new Error(`${owned.label} is still being acquired (record: ${path}); if no acquisition runs, remove that file`);
  return recorded.resource;
}

/** A failed acquisition leaves nothing behind: it drops its own claim, never another's. */
async function abandonClaim<R>(path: string, owned: OwnedResource<R>, token: string, error: unknown): Promise<never> {
  try {
    if ((await readOwnership(path, owned))?.token === token) await removeOwnership(path);
  } catch (cleanup) {
    throw new AggregateError([error, cleanup], `${owned.label} startup failed, and its claim ${path} could not be dropped`);
  }
  throw error;
}

/** An acquisition whose record cannot be completed stops what it started, then drops its claim. */
async function abandonAcquisition<R>(path: string, owned: OwnedResource<R>, token: string, resource: R, error: unknown): Promise<never> {
  try { await owned.release(resource); } catch (cleanup) {
    throw new AggregateError([error, cleanup], `${owned.label} startup and cleanup failed`);
  }
  return abandonClaim(path, owned, token, error);
}

async function readOwnership<R>(path: string, owned: OwnedResource<R>): Promise<Recorded<R> | undefined> {
  const value = await readJsonRecord<unknown>(path);
  if (value === undefined) return undefined;
  const { token, resource } = (value ?? {}) as { token?: unknown; resource?: unknown };
  const decoded = resource === undefined ? undefined : owned.decode(resource);
  if (typeof token !== "string" || (resource !== undefined && decoded === undefined)) {
    throw new Error(`${owned.label} ownership record ${path} was not written by this version of journey-mesh; stop what it names, then remove it`);
  }
  return Object.freeze({ token, ...(decoded === undefined ? {} : { resource: decoded }) });
}
