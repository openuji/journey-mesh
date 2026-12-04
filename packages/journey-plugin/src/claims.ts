/**
 * Machine-wide claims on physical devices, in the folder Docker Compose claims its projects in, so two configurations
 * never own one device at once. A claim is created exclusively and names the ownership record that holds it.
 */
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { createJsonRecord, readJsonRecord, removeOwnership } from "./records.js";

/** A claim on one physical device. `name` says which in errors, e.g. `AVD pixel`; `path` is the claim file. */
export type DeviceClaim = Readonly<{ name: string; path: string }>;

/** The claim on the device `key` names, e.g. `android-avd:<avd>`, in `directory` (by default `~/.journey-mesh/claims`). */
export function deviceClaim(name: string, key: string, directory = join(homedir(), ".journey-mesh", "claims")): DeviceClaim {
  return Object.freeze({ name, path: join(directory, `${createHash("sha256").update(key).digest("hex").slice(0, 24)}.json`) });
}

/** Claim each device for the record at `record`. A device another record claims fails; it is never taken over. */
export async function createClaims(claims: readonly DeviceClaim[], record: string, token: string): Promise<void> {
  for (const claim of claims) {
    await createJsonRecord(claim.path, { token, record }).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      const owner = await readJsonRecord<{ record?: unknown }>(claim.path).catch(() => undefined);
      throw new Error(
        `${claim.name} is claimed by another configuration (record: ${String(owner?.record)}); stop it with journey-mesh services down, or remove ${claim.path} if that record is gone`,
        { cause: error }
      );
    });
  }
}

/** Remove the claims at `paths` that `token` holds; another's are left alone. */
export async function releaseClaims(paths: readonly string[], token: string): Promise<void> {
  for (const path of paths) {
    if ((await readJsonRecord<{ token?: unknown }>(path))?.token === token) await removeOwnership(path);
  }
}
