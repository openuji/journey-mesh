/**
 * One ownership protocol for every service that starts something that outlives a run, such as a device pool or a server.
 * The record at `path` names what one start started, in one of three states:
 * - `starting`: written before anything starts and updated as each part starts, so it names all that may run;
 * - `ready`: the start finished; only a ready resource is reused;
 * - `unconfirmed`: a stop failed; the record keeps what it names until a stop succeeds.
 * One run at a time uses the resource: a start or reuse holds the record's use lock until its release ends, and every
 * change to the record happens under that lock.
 */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { StartedService } from "./plugins.js";
import { startedService } from "./started-service.js";
import { createClaims, releaseClaims, type DeviceClaim } from "./claims.js";
import { createJsonRecord, readJsonRecord, removeOwnership, writeJsonRecord } from "./records.js";
import { dropUseLock, holdUseLock, withUseLock } from "./use-lock.js";

/** What a probe found of one part of a resource: it runs, it is gone, or the probe cannot tell, and why. */
export type PartState = "running" | "absent" | Readonly<{ unknown: string }>;

/** How a service reads, probes and stops the resource it records. */
export type OwnedResource<R> = Readonly<{
  /** Names the resource in errors, e.g. `Android device pool`. */
  label: string;
  /** The recorded resource, or undefined when the record holds something this service did not write. */
  decode(value: unknown): R | undefined;
  /** The state of each part of the resource (a device, a process). A probe that throws cannot tell. */
  running(resource: R): Promise<readonly PartState[]>;
  /** Stops what the resource names and confirms it, or throws. Stopping a part that already stopped succeeds. */
  release(resource: R): Promise<void>;
}>;

/** What a start gives its dependents. It does not depend on who started the resource. */
export type ServiceOutputs = Readonly<{ outputs: Readonly<Record<string, unknown>>; provenance?: unknown }>;
export type OwnedStart<R> = ServiceOutputs & Readonly<{ resource: R }>;

export type OwnedResourceStart<R> = Readonly<{
  /** The configuration this start runs with, as JSON. A ready resource is reused only when it was started with an equal one. */
  config: unknown;
  /** The physical devices this start claims machine-wide before it starts anything. */
  claims?: readonly DeviceClaim[];
  /** The outputs of a ready resource that runs whole under this configuration; throws when it cannot serve, e.g. does not answer. */
  reuse(resource: R): Promise<ServiceOutputs>;
  /** Starts the resource. `note` records all it has started so far: call it as each part starts and after each file it publishes. */
  acquire(note: (resource: R) => Promise<void>): Promise<OwnedStart<R>>;
}>;

const states = ["starting", "ready", "unconfirmed"] as const;
type Recorded<R> = Readonly<{
  state: (typeof states)[number];
  token: string;
  config: unknown;
  claims: readonly string[];
  resource?: R;
  reason?: string;
}>;

/**
 * Start a resource under the ownership protocol, holding the use lock until the returned release ends.
 * - A `ready` record is reused when every part runs under an equal configuration; its release only drops the lock.
 *   A part whose state is unknown, or a changed configuration, fails. Otherwise it is stopped, and a fresh start follows.
 * - A `starting` record belongs to a start that died, and an `unconfirmed` one to a stop that failed: it is stopped first.
 * - A fresh start records itself and claims its devices before anything starts. A failed one stops what it recorded.
 *   Its release stops the resource, or fails when the record is gone or names another start.
 */
export async function startOwnedResource<R>(path: string, owned: OwnedResource<R>, start: OwnedResourceStart<R>): Promise<StartedService> {
  const token = randomUUID();
  return holdUseLock(path, owned.label, token, async () => {
    const reused = await reuseOrStop(path, owned, start);
    if (reused) return startedService(reused.outputs, reused.provenance, releaseOnce(() => dropUseLock(path, token)));
    const acquired = await acquireRecorded(path, owned, start, token);
    return startedService(acquired.outputs, acquired.provenance, releaseOnce(() => withUseLock(path, owned.label, token, () => releaseOwn(path, owned, token))));
  });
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

/** Explicit shutdown (`journey-mesh services down`): under the use lock, stop whatever the record at `path` names. No record is nothing to stop. */
export async function releaseRecorded<R>(path: string, owned: OwnedResource<R>): Promise<void> {
  await withUseLock(path, owned.label, randomUUID(), async () => {
    const recorded = await readOwnership(path, owned);
    if (recorded) await stopRecorded(path, owned, recorded);
  });
}

/** The outputs of a reusable `ready` record. Any other record is stopped, and nothing is returned. */
async function reuseOrStop<R>(path: string, owned: OwnedResource<R>, start: OwnedResourceStart<R>): Promise<ServiceOutputs | undefined> {
  const recorded = await readOwnership(path, owned);
  if (!recorded) return undefined;
  const reused = recorded.state === "ready" ? await reuseReady(path, owned, recorded, start) : undefined;
  if (!reused) await stopRecorded(path, owned, recorded);
  return reused;
}

/** In order: a part whose state is unknown fails, a changed configuration fails, and a resource that runs whole is reused. */
async function reuseReady<R>(path: string, owned: OwnedResource<R>, recorded: Recorded<R>, start: OwnedResourceStart<R>): Promise<ServiceOutputs | undefined> {
  const resource = recorded.resource as R;
  const found = await probe(owned, resource);
  const unknown = found.flatMap((state) => typeof state === "object" ? [state.unknown] : []);
  if (unknown.length) throw new Error(`Cannot tell whether ${owned.label} recorded in ${path} still runs: ${unknown.join("; ")}`);
  if (!isDeepStrictEqual(recorded.config, jsonValue(start.config))) {
    throw new Error(`${owned.label} recorded in ${path}: its configuration changed since it was started; stop it with journey-mesh services down`);
  }
  return found.length > 0 && found.every((state) => state === "running") ? start.reuse(resource) : undefined;
}

/** Each part's state; a probe that throws cannot tell. */
async function probe<R>(owned: OwnedResource<R>, resource: R): Promise<readonly PartState[]> {
  return owned.running(resource).catch((error: unknown) => [{ unknown: reason(error) }]);
}

/** Record the start, claim its devices, start the resource as it notes each part, and mark it ready. A failure stops what was noted. */
async function acquireRecorded<R>(path: string, owned: OwnedResource<R>, start: OwnedResourceStart<R>, token: string): Promise<OwnedStart<R>> {
  const claims = start.claims ?? [];
  let recorded: Recorded<R> = Object.freeze({ state: "starting", token, config: jsonValue(start.config), claims: claims.map((claim) => claim.path) });
  await createJsonRecord(path, recorded).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    throw new Error(`${owned.label} was recorded by another start meanwhile (record: ${path}); stop it with journey-mesh services down`, { cause: error });
  });
  const note = async (resource: R) => {
    await writeJsonRecord(path, { ...recorded, resource });
    recorded = Object.freeze({ ...recorded, resource });
  };
  try {
    await createClaims(claims, path, token);
    const acquired = await start.acquire(note);
    recorded = Object.freeze({ ...recorded, resource: acquired.resource });
    await writeJsonRecord(path, { ...recorded, state: "ready" });
    return acquired;
  } catch (error) {
    return abandonStart(path, owned, recorded, error);
  }
}

/** A failed start stops what it recorded. When that stop fails too, the record stays, unconfirmed, for `services down`. */
async function abandonStart<R>(path: string, owned: OwnedResource<R>, recorded: Recorded<R>, error: unknown): Promise<never> {
  try { await stopRecorded(path, owned, recorded); } catch (cleanup) {
    throw new AggregateError([error, cleanup], `${owned.label} startup failed, and stopping what it started failed; it stays recorded in ${path} until journey-mesh services down stops it`);
  }
  throw error;
}

/** A start's own release: it stops the resource while the record still names this start. */
async function releaseOwn<R>(path: string, owned: OwnedResource<R>, token: string): Promise<void> {
  const current = await readOwnership(path, owned);
  if (!current) throw new Error(`${owned.label} ownership record ${path} is gone; this acquisition's release cannot be confirmed`);
  if (current.token !== token) throw new Error(`${owned.label} is now owned by another acquisition; this release cannot be confirmed (record: ${path})`);
  await stopRecorded(path, owned, current);
}

/** Stop what the record names, then remove its device claims and the record. A stop that fails keeps both, the record as unconfirmed. */
async function stopRecorded<R>(path: string, owned: OwnedResource<R>, recorded: Recorded<R>): Promise<void> {
  if (recorded.resource !== undefined) {
    await owned.release(recorded.resource).catch(async (error: unknown) => {
      await writeJsonRecord(path, { ...recorded, state: "unconfirmed", reason: reason(error) }).catch((write: unknown) => {
        throw new AggregateError([error, write], `${owned.label} did not stop, and its record ${path} could not be kept as unconfirmed`);
      });
      throw error;
    });
  }
  await releaseClaims(recorded.claims, recorded.token);
  await removeOwnership(path);
}

async function readOwnership<R>(path: string, owned: OwnedResource<R>): Promise<Recorded<R> | undefined> {
  const value = await readJsonRecord<unknown>(path);
  if (value === undefined) return undefined;
  const recorded = decodeRecord(value, owned.decode);
  if (!recorded) throw new Error(`${owned.label} ownership record ${path} was not written by this version of journey-mesh; stop what it names, then remove it`);
  return recorded;
}

/** A record of a known state whose resource decodes; a `ready` record names its resource. */
function decodeRecord<R>(value: unknown, decode: OwnedResource<R>["decode"]): Recorded<R> | undefined {
  const { state, token, config, claims, resource, reason } = (value ?? {}) as Partial<Record<keyof Recorded<R>, unknown>>;
  const decoded = resource === undefined ? undefined : decode(resource);
  const valid = states.includes(state as Recorded<R>["state"]) && typeof token === "string"
    && Array.isArray(claims) && claims.every((claim) => typeof claim === "string")
    && (decoded !== undefined || (resource === undefined && state !== "ready"));
  if (!valid) return undefined;
  return Object.freeze({
    state: state as Recorded<R>["state"], token: token as string, config, claims: claims as string[],
    ...(decoded === undefined ? {} : { resource: decoded }), ...(typeof reason === "string" ? { reason } : {})
  });
}

const jsonValue = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
