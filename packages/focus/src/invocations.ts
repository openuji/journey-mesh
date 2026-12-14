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
  assignmentFor, type ModelView, type PathProposal, type ResolveInput, type Resolver, type ResolverPolicies
} from "@journey-mesh/model-ujg/extension";
import { findPath, type PathResult, type SearchLimits, type SessionStart } from "./search.js";

/** The bounds of each target's search. Replay's own limit still bounds all proposals together. */
export const invocationSearchLimits: SearchLimits = Object.freeze({ maxDepth: 256, maxConfigurations: 4096 });

/** The coverage target: an InvokingTransition, returned from by one exit-taking edge of its invoked Journey. */
type ReturnTarget = Readonly<{ invocation: string; exitEdge: string }>;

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
  const bound = model.graph.journeys.get(journey)!.entries.filter((entry) => [...model.entryBinding.entryBindings.values()].some((binding) => binding.entry === entry));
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

/** The Transitions by which the Journey that `invocation` invokes reaches one of its own JourneyExits. */
function exitEdges(model: ModelView, invocation: string): readonly string[] {
  const toEntry = model.graph.entryTransitions.get(invocation)!.toEntry;
  if (toEntry === undefined) unsupported(`${invocation} selects its entry by an EntrySelector; it has no invoked Journey whose returns can be listed`);
  const invoked = model.graph.journeys.get(model.graph.entries.get(toEntry!)!.journey)!;
  const edges = invoked.transitions.filter((edge) => invoked.exits.includes(model.graph.transitions.get(edge)!.to)).sort();
  if (!edges.length) unsupported(`${invocation} has no return target: ${invoked.id} has no Transition to one of its own JourneyExits`);
  return edges;
}

function returnTargets(model: ModelView, journey: string): readonly ReturnTarget[] {
  const invocations = new Set(scopeStates(model, journey).flatMap((state) => {
    const vertex = model.graph.vertices.get(state)!;
    return vertex.kind === "state" ? vertex.toEntryTransitions.filter((edge) => model.graph.entryTransitions.get(edge)!.kind === "invoking") : [];
  }));
  if (!invocations.size) unsupported(`${journey} offers no InvokingTransition; there is no invocation return to cover`);
  return [...invocations].sort().flatMap((invocation) => exitEdges(model, invocation).map((exitEdge) => ({ invocation, exitEdge })));
}

function missed(start: SessionStart, target: ReturnTarget, result: Extract<PathResult, { blocked: unknown }>): never {
  const outcome = result.truncated.length
    ? `was not found within the search's ${result.truncated.join(" and ")} limit; its reachability is not established`
    : `has no supported structural witness from ${start.open.entry}`;
  const blockers = result.blocked.map((item) => `${item.edge} at ${item.source} (${item.kind}: ${item.detail})`).join("; ");
  return unsupported(`the return ${target.invocation} -> ${target.exitEdge} ${outcome}${blockers ? `; blockers: ${blockers}` : ""}`);
}

function proposalFor(input: ResolveInput, start: SessionStart, target: ReturnTarget): PathProposal {
  const result = findPath(input, start, (step) => step.candidate.edge === target.exitEdge && step.invocationReturn?.edge === target.invocation, invocationSearchLimits);
  if ("blocked" in result) return missed(start, target, result);
  return Object.freeze({ name: `${target.invocation} -> ${target.exitEdge}`, steps: result.found });
}

function resolveInvocations(input: ResolveInput): readonly PathProposal[] {
  const journey = selectedJourney(input.model, input.selection);
  const entry = boundEntry(input.model, journey);
  const opened = input.kernel.open({ entry });
  const start: SessionStart = { open: { entry }, session: assignmentFor(input.model, opened, [...opened.journeys.keys()], entry) };
  return Object.freeze(returnTargets(input.model, journey).map((target) => proposalFor(input, start, target)));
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
