// The reference `invocations` resolver (Stage 7a). With `select` naming a Journey, it proposes one path for each
// invocation-return alternative in that Journey's scope: an InvokingTransition with each Transition its invoked Journey
// takes to one of its own JourneyExits. Each path is the shortest structural witness from the Journey's bound entry.
// Every alternative is covered or resolution fails; a proposal is planned coverage, not a claim about which guarded
// outcome the application takes, and no Condition is evaluated.
//
// The shortest structural witness is not necessarily the shortest compilable one. Replay and lowering validate each
// proposal as for any resolver (session assignment of the Journeys it enters, observations, materializations); when they
// reject a witness the compile fails, and no longer witness is tried. Their validation is not repeated here.
import { UjgCompileError } from "@journey-mesh/model-ujg";
import {
  assignmentFor, entryAlternatives, entryPositions, positionKey, entryBindingsOf, entryTransitionsFrom, exitTransitions, type ConcretePosition, type ModelView, type PathProposal, type ResolveInput, type Resolver, type ResolverPolicies
} from "@journey-mesh/model-ujg/extension";
import { findPath, type PathResult, type SearchLimits, type SessionStart } from "./search.js";

/** The bounds of each target's search. Replay's own limit still bounds all proposals together. */
export const invocationSearchLimits: SearchLimits = Object.freeze({ maxDepth: 256, maxConfigurations: 4096 });

/** The coverage target: an InvokingTransition, returned from by one exit-taking edge of its invoked Journey. */
type ReturnTarget = Readonly<{ invocation: string; entry: string; exitEdge: string; position?: ConcretePosition }>;

const name = "invocations";
/** The one witness strategy, recorded in operation provenance; overrides of it are rejected. */
const policies: ResolverPolicies = Object.freeze({ witness: "shortest" });

const unsupported = (message: string): never => {
  throw new UjgCompileError("unsupported-feature", `Resolver ${name}: ${message}`);
};

function selectedJourney(model: ModelView, selection: string | undefined): string {
  if (selection === undefined) return unsupported("select the Journey whose invocation returns to cover");
  if (model.graph.journeys.has(selection)) return selection;
  return unsupported(`select a Journey; ${selection} is ${model.scenario.scenarios.has(selection) ? "a Scenario" : "not a Journey"}`);
}

function boundEntry(model: ModelView, journey: string): string {
  const bound = model.graph.journeys.get(journey)!.entries.filter((entry) => entryBindingsOf(model.entryBinding, entry).length > 0);
  if (bound.length !== 1) unsupported(`${journey} needs exactly one JourneyEntry with an EntryBinding to open, and has ${bound.length}`);
  return bound[0]!;
}

/** The States of `journey` and, recursively, of the child Journeys of its CompositeStates; invoked Journeys are not walked. */
function scopeStates(model: ModelView, journey: string): readonly string[] {
  const journeys = [journey];
  const states: string[] = [];
  for (let index = 0; index < journeys.length; index++) {
    for (const id of model.graph.journeys.get(journeys[index]!)!.states) {
      const vertex = model.graph.vertices.get(id)!;
      if (vertex.kind === "state") states.push(id);
      if (vertex.kind === "composite") journeys.push(...vertex.subjourneys.filter((child) => !journeys.includes(child)));
    }
  }
  return states;
}

/** The returns of an invocation: the Transitions by which the Journey it invokes exits. */
function exitEdges(input: ResolveInput, invocation: string): readonly ReturnTarget[] {
  const { model, kernel } = input;
  const edge = model.graph.entryTransitions.get(invocation)!;
  const targets = entryPositions(model.graph, kernel.representation.structure, edge).flatMap((position) =>
    entryAlternatives(model.graph, kernel.representation.structure, edge, position).entries.flatMap((entry) => {
      const invoked = model.graph.entries.get(entry)!.journey;
      return exitTransitions(model.graph, invoked).map((edge) => ({ invocation, entry, exitEdge: edge.id, ...(position ? { position } : {}) }));
    }));
  if (!targets.length) unsupported(`${invocation} has no return target: no permitted destination has a Transition to one of its own JourneyExits`);
  return targets;
}

function returnTargets(input: ResolveInput, journey: string): readonly ReturnTarget[] {
  const { model } = input;
  const offered = scopeStates(model, journey).flatMap((state) => entryTransitionsFrom(model.graph, state));
  const invocations = new Set(offered.filter((edge) => edge.kind === "invoking").map((edge) => edge.id));
  if (!invocations.size) unsupported(`${journey} offers no InvokingTransition; there is no invocation return to cover`);
  return [...invocations].sort().flatMap((invocation) => exitEdges(input, invocation));
}

function missed(start: SessionStart, target: ReturnTarget, result: Extract<PathResult, { blocked: unknown }>): never {
  const outcome = result.truncated.length
    ? `was not found within the search's ${result.truncated.join(" and ")} limit; its reachability is not established`
    : `has no supported structural witness from ${start.open.entry}`;
  const blockers = result.blocked.map((item) => `${item.edge} at ${item.source} (${item.kind}: ${item.detail})`).join("; ");
  return unsupported(`the return ${target.invocation} -> ${target.exitEdge} ${outcome}${blockers ? `; blockers: ${blockers}` : ""}`);
}

function proposalFor(input: ResolveInput, start: SessionStart, target: ReturnTarget): PathProposal {
  const result = findPath(input, start, (step) => step.candidate.edge === target.exitEdge && step.invocationReturn?.edge === target.invocation && step.before.journeys.get(step.candidate.source)?.entry === target.entry && (target.position === undefined || (step.invocationReturn?.position !== undefined && positionKey(step.invocationReturn.position) === positionKey(target.position))), invocationSearchLimits);
  if ("blocked" in result) return missed(start, target, result);
  return Object.freeze({ name: `${target.invocation} -> ${target.exitEdge}${target.position ? ` at ${positionKey(target.position)} via ${target.entry}` : ""}`, steps: result.found });
}

function resolveInvocations(input: ResolveInput): readonly PathProposal[] {
  if (input.options && Object.keys(input.options).length) unsupported(`unknown options: ${Object.keys(input.options).join(", ")}`);
  const journey = selectedJourney(input.model, input.selection);
  const entry = boundEntry(input.model, journey);
  const opened = input.kernel.open({ entry });
  const start: SessionStart = { open: { entry }, opened, session: assignmentFor(input.model, opened, [...opened.journeys.keys()], entry) };
  return Object.freeze(returnTargets(input, journey).map((target) => proposalFor(input, start, target)));
}

export const focusInvocationsResolver: Resolver = Object.freeze({
  name,
  policies,
  resolve: resolveInvocations,
  bind(selection: ResolverPolicies): Resolver {
    for (const [slot, value] of Object.entries(selection)) {
      if (!Object.hasOwn(policies, slot) || policies[slot] !== value) {
        const own = Object.entries(policies).map(([key, item]) => `${key}=${item}`).join(", ");
        unsupported(`its policies are ${own}; ${slot}=${value} is not supported`);
      }
    }
    return focusInvocationsResolver;
  }
});
