// The two ways a relationship reaches the experience, without lowering: the built-in Scenario resolution, over a model's
// Scenario or over one Step of Graph data, and the whole paths of a custom resolver. Each goes as far as the Graph and
// what was supplied allow.
import type { Configuration } from "../../src/graph/configuration.js";
import type { OpenRef } from "../../src/graph/scope.js";
import type { Instruction } from "../../src/instruction.js";
import type { UjgModel } from "../../src/model/model.js";
import { scenarioAuthority } from "../../src/planner/authority.js";
import type { Id } from "../../src/modules/core.js";
import { Experience } from "../../src/planner/experience.js";
import type { ConcreteFrontier } from "../../src/planner/frontier.js";
import { createKernel, type SemanticKernel } from "../../src/planner/kernel.js";
import type { MemberRequirement } from "../../src/planner/members.js";
import { applyProposals } from "../../src/planner/proposals.js";
import { sessionId, type CompletionMode, type PathProposal, type Resolver, type SessionKey } from "../../src/planner/resolver.js";
import { scenarioOptions, type SelectionItem } from "../../src/planner/scenario-options.js";
import { resolveScenario, type Resolution } from "../../src/planner/scenario.js";
import type { RepresentationInput } from "../../src/representation.js";
import { byId } from "./records.js";

export const testSession: SessionKey = { personaId: "urn:test:persona", touchpointId: "urn:test:touchpoint" };

/** The model with one Persona on one Touchpoint that names every Journey, so that any configuration is the test's. */
function attended(model: UjgModel): UjgModel {
  const { personaId, touchpointId } = testSession;
  return {
    ...model, surface: {
      ...model.surface,
      personas: byId({ id: personaId, touchpoints: [touchpointId] }),
      touchpoints: byId({ id: touchpointId, journeys: [...model.graph.journeys.keys()] })
    }
  };
}

/** What an experience holds, and either what it left aside or the frontier it ends at. */
function outcomeOf(experience: Experience, resolution: Resolution) {
  const next = resolution.next();
  const { instructions, moves } = experience;
  return next.done
    ? { instructions, moves, evidence: { ...next.value, ...experience.evidence() } }
    : { instructions, moves, evidence: experience.evidence(), frontier: next.value.gap as ConcreteFrontier };
}

/** The built-in Scenario resolution of the model's Scenario over what was supplied, with the `options` of its selection. */
export function resolveSupplied(model: UjgModel, representation: RepresentationInput = {}, options?: Readonly<Record<string, unknown>>) {
  const parsed = scenarioOptions(model, options);
  const experience = new Experience(model, createKernel(model, representation), { name: "scenario" }, parsed.completion);
  return outcomeOf(experience, resolveScenario(experience, scenarioAuthority(model, undefined, undefined, parsed.members), parsed));
}

export type ResolveStepOptions = Readonly<{
  select?: readonly SelectionItem[];
  members?: readonly MemberRequirement[];
  completion?: CompletionMode;
  kernel?: SemanticKernel;
}>;

const stepId = "urn:test:step";
type Movement = Exclude<Instruction, { kind: "state" }>;

/** The built-in Scenario resolution of one Step on the CompositeState `subject`, for a session that stands at `open`. */
export function resolveStep(model: UjgModel, open: OpenRef, subject: Id, options: ResolveStepOptions = {}) {
  const acted = attended(model);
  const { select, members = [], completion = "reject-active-invocations", kernel = createKernel(acted) } = options;
  const experience = new Experience(acted, kernel, { name: "scenario" }, completion);
  experience.open(open, testSession, { provenance: {} });
  const scenario = "urn:test:scenario";
  const step = { step: stepId, scenario, scenarioPath: [stepId], subject, effectiveConditions: [] };
  const outcome = outcomeOf(experience, resolveScenario(experience, { scenario, steps: [step], members }, { members, completion, ...(select ? { select } : {}) }));
  const configuration: Configuration = experience.sessions.get(sessionId(testSession))!.configuration;
  const taken = outcome.moves.map((move) => outcome.instructions[move.instructionIndex]!.instruction as Movement);
  return {
    ...outcome, configuration, taken,
    edges: outcome.moves.map((move) => move.edge),
    /** The movements that are required exit continuations. */
    required: taken.map((instruction) => instruction.kind === "control-flow"),
    ...("frontier" in outcome ? {} : { endpoint: outcome.evidence.endpoints![0]!.slice(`${stepId}: `.length) })
  };
}

export type ApplyOptions = Readonly<{ kernel?: SemanticKernel; completion?: CompletionMode }>;

/** The whole paths of a custom resolver, applied to a new experience. */
export function applied(model: UjgModel, resolver: Pick<Resolver, "name" | "policies">, proposals: readonly PathProposal[], options: ApplyOptions = {}) {
  const experience = new Experience(model, options.kernel ?? createKernel(model), resolver, options.completion);
  return outcomeOf(experience, applyProposals(experience, resolver.name, proposals));
}
