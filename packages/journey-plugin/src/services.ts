import { knownFields, nonemptyString, plainObject, safeInteger } from "./contract-parsers.js";
import { contract } from "./plugins.js";

/** Public identity only. Runtime paths and credentials never belong here. */
export type SourceIdentity = Readonly<{
  repository: string;
  sourceSha: string;
  pullRequest?: number;
  version?: string;
}>;
export type SourceCheckout = Readonly<{ directory: string; identity: SourceIdentity }>;

export function sourceIdentity(value: unknown): SourceIdentity {
  const item = plainObject(value, "sourceIdentity");
  knownFields(item, ["repository", "sourceSha", "pullRequest", "version"], "sourceIdentity");
  if (typeof item.repository !== "string" || !/^https:\/\//.test(item.repository)) throw new Error("Invalid source identity repository");
  if (typeof item.sourceSha !== "string" || !/^[a-f0-9]{40}$/.test(item.sourceSha)) throw new Error("Invalid source identity sourceSha");
  const pullRequest = item.pullRequest === undefined ? undefined : safeInteger(item.pullRequest, "sourceIdentity.pullRequest", 1);
  if (item.version !== undefined && typeof item.version !== "string") throw new Error("Invalid source identity version");
  return Object.freeze({
    repository: item.repository,
    sourceSha: item.sourceSha,
    ...(pullRequest === undefined ? {} : { pullRequest }),
    ...(item.version === undefined ? {} : { version: item.version })
  });
}

export function sourceCheckout(value: unknown): SourceCheckout {
  const item = plainObject(value, "sourceCheckout");
  knownFields(item, ["directory", "identity"], "sourceCheckout");
  return Object.freeze({
    directory: nonemptyString(item.directory, "sourceCheckout.directory"),
    identity: sourceIdentity(item.identity)
  });
}

export const sourceIdentityContract = contract<SourceIdentity>("@openuji/source-identity/v1", sourceIdentity);
export const sourceCheckoutContract = contract<SourceCheckout>("@openuji/source-checkout/v1", sourceCheckout);
