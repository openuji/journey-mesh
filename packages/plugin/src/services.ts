import { knownOptions, optionsObject } from "./options.js";
import { contract } from "./plugins.js";

/** Public identity only. Runtime paths and credentials never belong here. */
export type SourceIdentity = Readonly<{
  repository: string;
  sourceSha: string;
  pullRequest?: number;
  version?: string;
}>;
/** The provider preserves this checkout at its resolved commit. Build in a private copy if writes are needed. */
export type SourceCheckout = Readonly<{ directory: string; identity: SourceIdentity }>;

function validatePullRequest(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error("Invalid source identity pullRequest");
  return value;
}

export function sourceIdentity(value: unknown): SourceIdentity {
  const item = optionsObject(value, "sourceIdentity");
  knownOptions(item, ["repository", "sourceSha", "pullRequest", "version"]);
  if (typeof item.repository !== "string" || !/^https:\/\//.test(item.repository)) throw new Error("Invalid source identity repository");
  if (typeof item.sourceSha !== "string" || !/^[a-f0-9]{40}$/.test(item.sourceSha)) throw new Error("Invalid source identity sourceSha");
  const pullRequest = validatePullRequest(item.pullRequest);
  if (item.version !== undefined && typeof item.version !== "string") throw new Error("Invalid source identity version");
  return Object.freeze({
    repository: item.repository,
    sourceSha: item.sourceSha,
    ...(pullRequest === undefined ? {} : { pullRequest }),
    ...(item.version === undefined ? {} : { version: item.version })
  });
}

export const sourceIdentityContract = contract<SourceIdentity>("@journey-mesh/source-identity/v1", sourceIdentity);
export const sourceCheckoutContract = contract<SourceCheckout>("@journey-mesh/source-checkout/v1");
