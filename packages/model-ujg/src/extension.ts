// The model-extension contract of this binding: what a host-loaded `model-extension` plugin adds to the UJG
// model, and the resolver and check-provider interfaces its components implement. A resolver only proposes; a check
// provider only declares checks; the core replays every path and validates every reference.
import { contract } from "@journey-mesh/plugin";

import type { CheckProvider } from "./planner/checks.js";
import type { ModelResolver } from "./planner/resolver.js";

export type UjgModelExtension = Readonly<{
  /** Resolvers by name (native step-level or batch); a journey item selects one as `<extension id>/<name>`. */
  resolvers?: Readonly<Record<string, ModelResolver>>;
  /** Check providers by name; a journey item selects them as `<extension id>/<name>`. */
  checks?: Readonly<Record<string, CheckProvider>>;
}>;

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function parseResolver(name: string, value: unknown): ModelResolver {
  if (!name || name.includes("/")) throw new Error(`Resolver name ${JSON.stringify(name)} must be nonempty and contain no "/"`);
  const hasResolve = isObject(value) && typeof value.resolve === "function";
  const hasStart = isObject(value) && typeof value.start === "function";
  if (!isObject(value) || typeof value.name !== "string" || hasResolve === hasStart || (value.bind !== undefined && typeof value.bind !== "function")) {
    throw new Error(`Resolver ${name} must have a name and either a resolve or start function (not both), and bind must be a function when present`);
  }
  return value as unknown as ModelResolver;
}

function parseCheckProvider(name: string, value: unknown): CheckProvider {
  if (!name || name.includes("/")) throw new Error(`Check provider name ${JSON.stringify(name)} must be nonempty and contain no "/"`);
  if (!isObject(value) || typeof value.checks !== "function") {
    throw new Error(`Check provider ${name} must have a checks function`);
  }
  return value as unknown as CheckProvider;
}

function parseRecord<T>(value: unknown, kind: string, parseItem: (name: string, item: unknown) => T): Readonly<Record<string, T>> {
  if (!isObject(value)) throw new Error(`A UJG model extension's ${kind} must be an object`);
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([name, item]) => [name, parseItem(name, item)])));
}

const extensionKeys = { resolvers: true, checks: true } satisfies Record<keyof UjgModelExtension, true>;

function parseExtension(value: unknown): UjgModelExtension {
  if (!isObject(value)) throw new Error("A UJG model extension must be an object");
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(extensionKeys, key)) throw new Error(`A UJG model extension has no ${key}; it may declare resolvers or checks`);
  }
  return Object.freeze({
    ...(value.resolvers === undefined ? {} : { resolvers: parseRecord(value.resolvers, "resolvers", parseResolver) }),
    ...(value.checks === undefined ? {} : { checks: parseRecord(value.checks, "checks", parseCheckProvider) })
  });
}

export const ujgModelExtension = contract<UjgModelExtension>("@journey-mesh/ujg-model-extension/v2", parseExtension);

export type {
  CandidateRef, CompletionMode, ConcreteFrontier, ModelResolver, ModelView, PathProposal, PlannedEvidence,
  ProposedStep, ResolveInput, Resolver, ResolverPolicies, SelectionInput, Selector, SelectorDecision, SelectorStep,
  SemanticSessionView, SemanticView, SessionKey, StayRef, StepResolver
} from "./planner/resolver.js";
export type { Frontier } from "./planner/frontier.js";
export type { CheckProvider, MoveRef, ProposedCheck, ResolvedPathMove, ResolvedPathView } from "./planner/checks.js";
export type { Candidate, CompletionBlocker, KernelView } from "./planner/kernel.js";
export type { Configuration } from "./graph/configuration.js";
export type { Footprint } from "./graph/footprint.js";
export type { InvocationReturn } from "./graph/invocation.js";
export type { OpenRef } from "./graph/scope.js";
export type { ResolvedMove } from "./planner/walk.js";
// The binding's own authorities, exposed so a resolver reuses them instead of re-deriving Graph semantics. Replay
// still recomputes and validates everything a resolver proposes.
export { candidateKey, candidateRef } from "./graph/candidates.js";
export { journeyPath } from "./graph/configuration.js";
export { observableLeaves } from "./graph/invocation.js";
export { sessionId } from "./planner/resolver.js";
export { entryTransitionsFrom, exitTransitions } from "./graph/edges.js";
export { entryBindingsOf } from "./modules/entry-binding.js";
export { resolveMove } from "./planner/walk.js";
export { frontierOf, movementFrontier } from "./planner/frontier.js";
export { assignmentFor } from "./surface/assignment.js";

export type { ConcreteStructure } from "./graph/concrete.js";
export type { ConcreteMember, ConcretePosition, ConcreteScope } from "./graph/position.js";

export { configurationKey } from "./graph/identity.js";
export { permittedEntries } from "./graph/model.js";
export { entryAlternatives, entryPositions } from "./graph/concrete.js";
export { memberKey, positionKey } from "./graph/position.js";
export { breadthFirst, type SearchLimits, type SearchLimit } from "./planner/search.js";
export { currentRequirements, fixtureMembers, memberPath, qualifyingDestinations, type CurrentRequirement, type MemberRequirement, type MemberSearch } from "./planner/members.js";
