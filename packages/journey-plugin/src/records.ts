/** Node-only JSON records under a configuration's `.runtime/`: placed atomically, created exclusively or replaced on purpose. */
import { createHash, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";

export function ownershipPath(configPath: string, componentId: string): string {
  return resolve(dirname(configPath), ".runtime/services", createHash("sha256").update(configPath + "\0" + componentId).digest("hex").slice(0, 24) + ".json");
}
export async function readJsonRecord<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, "utf8")) as T; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
/** Atomically replace the record at `path`. */
export async function writeJsonRecord(path: string, value: unknown): Promise<void> {
  await placeJsonRecord(path, value, rename);
}
/** Atomically create the record at `path`; an existing record is left alone and rejects with `EEXIST`. */
export async function createJsonRecord(path: string, value: unknown): Promise<void> {
  await placeJsonRecord(path, value, link);
}
async function placeJsonRecord(path: string, value: unknown, place: (temporary: string, path: string) => Promise<void>): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, JSON.stringify(value) + "\n", { mode: 0o600 }); await place(temporary, path); }
  finally { await rm(temporary, { force: true }); }
}
export async function removeOwnership(path: string): Promise<void> { await rm(path, { force: true }); }

/**
 * Hold the exclusive lock file at `lockPath` while `work` releases what `owner` names, so two releases never interleave.
 * A second release rejects at once. `work` may unlock early, e.g. before it drops a claim a new acquisition will take.
 */
export async function withReleaseLock<T>(
  lockPath: string,
  owner: Readonly<{ label: string; token: string }>,
  work: (unlock: () => Promise<void>) => Promise<T>
): Promise<T> {
  await createJsonRecord(lockPath, { token: owner.token }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    throw new Error(`${owner.label} release is already in progress (lock: ${lockPath})`, { cause: error });
  });
  let held = true;
  const unlock = async () => {
    if (!held) return;
    held = false;
    await removeOwnership(lockPath);
  };
  try { return await work(unlock); }
  finally { await unlock(); }
}
