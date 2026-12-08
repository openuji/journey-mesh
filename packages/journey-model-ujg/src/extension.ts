// The model-extension contract of this binding (D13): what a host-loaded `model-extension` plugin adds to the UJG
// model, and the resolver interface its resolvers implement. A resolver only proposes; the core replays every path.
import { contract } from "@openuji/journey-plugin";

import type { Resolver } from "./planner/resolver.js";

export type UjgModelExtension = Readonly<{
  /** Resolvers by name; a journey item selects one as `<extension id>/<name>`. */
  resolvers?: Readonly<Record<string, Resolver>>;
}>;

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function parseResolver(name: string, value: unknown): Resolver {
  if (!name || name.includes("/")) throw new Error(`Resolver name ${JSON.stringify(name)} must be nonempty and contain no "/"`);
  if (!isObject(value) || typeof value.name !== "string" || typeof value.resolve !== "function" || (value.bind !== undefined && typeof value.bind !== "function")) {
    throw new Error(`Resolver ${name} must have a name and a resolve function, and bind must be a function when present`);
  }
  return value as unknown as Resolver;
}

function parseExtension(value: unknown): UjgModelExtension {
  if (!isObject(value)) throw new Error("A UJG model extension must be an object");
  for (const key of Object.keys(value)) if (key !== "resolvers") throw new Error(`A UJG model extension has no ${key}; it may declare resolvers`);
  if (value.resolvers === undefined) return Object.freeze({});
  if (!isObject(value.resolvers)) throw new Error("A UJG model extension's resolvers must be an object");
  return Object.freeze({ resolvers: Object.freeze(Object.fromEntries(Object.entries(value.resolvers).map(([name, resolver]) => [name, parseResolver(name, resolver)]))) });
}

export const ujgModelExtension = contract<UjgModelExtension>("@openuji/ujg-model-extension/v1", parseExtension);

export type {
  CandidateRef, CompletionBlocker, Footprint, KernelView, ModelView, OpenRef, PathProposal, ProposedStep, ResolveInput, Resolver, ResolverPolicies, SessionKey
} from "./planner/resolver.js";
export { candidateRef } from "./planner/resolver.js";
