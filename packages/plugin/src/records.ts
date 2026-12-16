/** Files that other runs read: content digests, and replacements that never leave half a file. */
import { createHash, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { canonicalJson } from "@journey-mesh/core";

/** The SHA-256 of a JSON value, whatever the order of its keys. */
export const digestOf = (value: unknown): string => createHash("sha256").update(canonicalJson(value)).digest("hex");

export async function readJsonRecord<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, "utf8")) as T; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
export const writeJsonRecord = (path: string, value: unknown): Promise<void> => replaceFile(path, JSON.stringify(value) + "\n", 0o600);

/** Write a file in one step: a reader, also after an interruption, finds either the old content or the new one. */
export async function replaceFile(path: string, content: string, mode?: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { mode });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}
