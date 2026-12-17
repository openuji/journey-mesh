// The whole paths that a custom resolver states. Each step is untrusted: it names a relationship, which is applied to the
// experience only as far as the Graph permits it. They are stated from the opening, so where one lacks concrete
// information the resolution ends there: nothing read later could be given back to the resolver.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { isRecord, unsupported } from "../errors.js";
import { candidateKey } from "../graph/candidates.js";
import { compositeOccurrences } from "../graph/configuration.js";
import { observableLeaves } from "../graph/invocation.js";
import { scenarioProvenanceKeys } from "./authority.js";
import { experienceEvidenceKeys, stepLimit, type Experience } from "./experience.js";
import type { ConcreteFrontier } from "./frontier.js";
import { isSessionKey, sessionId, type PathProposal, type ProposedStep } from "./resolver.js";
import type { Resolution } from "./scenario.js";

type StepOf<K extends string> = Extract<ProposedStep, Record<K, unknown>>;
type StepKind = "open" | "move" | "observe";

/** The text fields that say what each kind of step is about. */
const stepFields = {
  open: ["entry"], move: ["edge", "source"], observe: ["occurrence", "vertex", "vertexOccurrence"]
} as const satisfies { [K in StepKind]: readonly (keyof StepOf<K>[K])[] };

const proposalKeys = { name: true, steps: true, evidence: true } as const satisfies Record<keyof PathProposal, true>;

/** Movement provenance that the experience derives; never accepted from a resolver. */
const derivedKeys = { concrete: true, conditionPremises: true, guardCondition: true, conditionSets: true, eligibilityBasis: true } as const;

const isText = (value: unknown) => typeof value === "string" && value.length > 0;

function assertStepShape(x: Experience, step: unknown): asserts step is ProposedStep {
  const kinds = isRecord(step) ? (Object.keys(stepFields) as StepKind[]).filter((kind) => Object.hasOwn(step, kind)) : [];
  if (!isRecord(step) || kinds.length !== 1) return x.reject(`a step is one of ${Object.keys(stepFields).join(", ")}`);
  const kind = kinds[0]!;
  const part = step[kind];
  if (!isRecord(part) || !stepFields[kind].every((field) => isText(part[field]))) x.reject(`the ${kind} step needs ${stepFields[kind].join(", ")}`);
  if (!isSessionKey(kind === "move" ? step.session : (part as Record<string, unknown>).session)) x.reject(`the ${kind} step needs a session of personaId and touchpointId`);
  if (step.provenance !== undefined && !isRecord(step.provenance)) x.reject("provenance must be a record");
}

/** A resolver's provenance neither states what is derived nor claims the authority of a Scenario. */
function provenanceOf(x: Experience, { provenance = {} }: ProposedStep): JourneySourceReferences {
  for (const key of Object.keys(provenance)) {
    if (Object.hasOwn(derivedKeys, key)) x.reject(`provenance ${key} is replay-derived, not a resolver's`);
    if (Object.hasOwn(scenarioProvenanceKeys, key)) x.reject(`provenance ${key} requires Scenario authority`);
  }
  return provenance;
}

function open(x: Experience, step: StepOf<"open">): ConcreteFrontier | undefined {
  return x.open(step.open, step.open.session, { provenance: provenanceOf(x, step) });
}

function move(x: Experience, step: StepOf<"move">): ConcreteFrontier | undefined {
  const id = sessionId(step.session);
  const { configuration } = x.session(id, "moves");
  const provenance = provenanceOf(x, step);
  // An untyped extension can leave out the stay a move is taken from; such a reference names no candidate.
  const key = step.move.from?.scope && candidateKey(step.move);
  const candidate = x.kernel.candidates(configuration).find((item) => candidateKey(item) === key)
    ?? x.reject(`${step.move.edge} at ${step.move.source} is not a current supported candidate in ${id}`);
  return x.move(id, candidate, { provenance, reportedAs: x.proposal });
}

function observe(x: Experience, step: StepOf<"observe">): ConcreteFrontier | undefined {
  const stay = step.observe;
  const id = sessionId(stay.session);
  const { configuration, provenance: held } = x.session(id, `observes ${stay.vertex}`);
  const provenance = step.provenance === undefined ? held : provenanceOf(x, step);
  x.assertNoRequired(`observes ${stay.vertex}`);
  const leaf = observableLeaves(configuration).find((item) => item.id === stay.occurrence);
  if (!leaf || leaf.vertex !== stay.vertex || leaf.vertexOccurrence !== stay.vertexOccurrence) {
    return x.reject(`observes ${stay.vertex} at ${stay.occurrence} (${stay.vertexOccurrence}), which is not an active observable State in ${id}`);
  }
  return x.observeStay(id, leaf, provenance);
}

function apply(x: Experience, step: unknown): ConcreteFrontier | undefined {
  assertStepShape(x, step);
  if ("open" in step) return open(x, step);
  if ("observe" in step) return observe(x, step);
  return move(x, step);
}

/**
 * The proposals' evidence, the lists under one key concatenated in proposal order. Evidence belongs to its producer:
 * a resolver's explains its decisions and never takes a key of what the experience derives itself.
 */
function evidenceOf(x: Experience, proposals: readonly PathProposal[]): Record<string, string[]> {
  const evidence: Record<string, string[]> = {};
  for (const proposal of proposals) {
    x.proposal = proposal.name;
    for (const [key, items] of Object.entries(proposal.evidence ?? {})) {
      if (Object.hasOwn(experienceEvidenceKeys, key)) x.reject(`evidence ${key} is replay's own, not a resolver's`);
      if (!Array.isArray(items) || !items.every((item) => typeof item === "string")) x.reject(`evidence ${key} must be a list of strings`);
      evidence[key] = [...evidence[key] ?? [], ...items];
    }
  }
  return evidence;
}

function assertProposals(x: Experience, resolver: string, proposals: unknown): asserts proposals is readonly PathProposal[] {
  if (!Array.isArray(proposals) || !proposals.every((item) => isRecord(item) && Array.isArray(item.steps))) unsupported(`Resolver ${resolver}: proposals must be a list of proposals with steps`);
  const steps = (proposals as readonly PathProposal[]).reduce((total, proposal) => total + proposal.steps.length, 0);
  if (proposals.length + steps > stepLimit) unsupported(`Resolver ${resolver}: ${proposals.length} proposals with ${steps} steps exceed the replay limit of ${stepLimit}`);
  for (const proposal of proposals as readonly PathProposal[]) {
    x.proposal = proposal.name;
    const unknown = Object.keys(proposal).find((key) => !Object.hasOwn(proposalKeys, key));
    if (unknown) x.reject(`a proposal has ${Object.keys(proposalKeys).join(", ")}, not ${unknown}`);
  }
}

/** One proposal: its steps, then its end, as far as neither is owed concrete information. */
function applyProposal(x: Experience, { name, steps }: PathProposal, index: number): ConcreteFrontier | undefined {
  x.proposalIndex = index;
  x.proposal = name;
  for (const step of steps) {
    const owed = apply(x, step);
    if (owed) return owed;
  }
  return x.end();
}

/** Applies the proposals of `resolver` to `x`, in order. */
export function* applyProposals(x: Experience, resolver: string, proposals: readonly PathProposal[]): Resolution {
  assertProposals(x, resolver, proposals);
  for (const [index, proposal] of proposals.entries()) {
    const owed = applyProposal(x, proposal, index);
    if (owed) {
      yield { gap: owed, evidence: evidenceOf(x, proposals) };
      break;
    }
  }
  return evidenceOf(x, proposals);
}
