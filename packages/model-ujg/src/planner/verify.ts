// Step-local verification: one proposed step at a time, checked against the Graph and, when bound, the Scenario
// authority, applied exactly once, and handed to the emitter. The built-in selector and resolver proposals both end here,
// and it reads a step as untrusted input.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { isRecord, unsupported } from "../errors.js";
import { candidateKey } from "../graph/candidates.js";
import { activeJourneys, compositeOccurrences, journeyOccurrence, withinScope, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../graph/configuration.js";
import type { Id } from "../modules/core.js";
import { assignmentFor } from "../surface/assignment.js";
import { scenarioProvenanceKeys } from "./authority.js";
import { flush, flushBeforeMove, frameOpening, leavesFor, observe, recordMove, recordUnobserved } from "./emit.js";
import { describeOmitted, scopeLeftBy } from "./evidence.js";
import { arrivalInAncestry } from "./frontier.js";
import type { Candidate } from "./kernel.js";
import {
  assertNoActiveInvocations, assertNoDerivedKeys, assertNoRequiredPending, emissionOf, recordDiscovered, reject, sessionBlockers, type Realization, type SessionState, type SessionStep
} from "./realization.js";
import { isSessionKey, sessionId, type ConcreteFrontier, type ProposedStep, type SessionKey } from "./resolver.js";
import { heldTargets } from "./targets.js";
import {
  activeStep, advanceSubject, assertScenarioMoveProvenance, assertScenarioOpenAllowed, bindScenarioArrival, bindScenarioOpen, commitScenarioArrival,
  enterScenarioStep, harvestActiveStep, prepareScenarioMove, recordScenarioExclusions, recordWitnesses, requestRequirements, type ScenarioMove
} from "./verify-scenario.js";

type StepOf<K extends string> = Extract<ProposedStep, Record<K, unknown>>;
type StepKind = "open" | "arrive" | "move" | "observe";

/** The text fields that say what each kind of step is about. */
const stepFields = {
  open: ["entry"], arrive: ["subject"], move: ["edge", "source"], observe: ["occurrence", "vertex", "vertexOccurrence"]
} as const satisfies { [K in StepKind]: readonly (keyof StepOf<K>[K])[] };

const isText = (value: unknown) => typeof value === "string" && value.length > 0;

function assertStepShape(run: Realization, step: unknown): asserts step is ProposedStep {
  const kinds = isRecord(step) ? (Object.keys(stepFields) as StepKind[]).filter((kind) => Object.hasOwn(step, kind)) : [];
  if (!isRecord(step) || kinds.length !== 1) return reject(run, `a step is one of ${Object.keys(stepFields).join(", ")}`);
  const kind = kinds[0]!;
  const part = step[kind];
  if (!isRecord(part) || !stepFields[kind].every((field) => isText(part[field]))) reject(run, `the ${kind} step needs ${stepFields[kind].join(", ")}`);
  if (!isSessionKey(kind === "move" ? step.session : (part as Record<string, unknown>).session)) reject(run, `the ${kind} step needs a session of personaId and touchpointId`);
  if (step.provenance !== undefined && !isRecord(step.provenance)) reject(run, "provenance must be a record");
}

/**
 * Applies one step. Where it cannot be applied before an observation that is owed, nothing of it is, and the arrival
 * that has to be identified first is returned; the same step is then proposed again.
 */
export function verifyStep(run: Realization, step: unknown): ConcreteFrontier | undefined {
  assertStepShape(run, step);
  if ("open" in step) return open(run, step);
  if ("arrive" in step) return arrive(run, step);
  if ("observe" in step) return observeExplicit(run, step);
  return move(run, step);
}

function assertExtensionProvenance(run: Realization, provenance: JourneySourceReferences | undefined): void {
  assertNoDerivedKeys(run, provenance);
  for (const key of Object.keys(provenance ?? {})) {
    if (Object.hasOwn(scenarioProvenanceKeys, key)) reject(run, `provenance ${key} requires Scenario authority`);
  }
}

function assertNothingPending(run: Realization, action: string): void {
  assertNoRequiredPending(run, action);
  assertNoActiveInvocations(run, action);
}

function assertOpenAssignment(run: Realization, configuration: Configuration, entry: Id, key: SessionKey): void {
  const leaves = run.kernel.observableLeaves(configuration).map((item) => item.id);
  const assigned = leaves.length ? assignmentFor(run.model, configuration, leaves, entry) : key;
  if (sessionId(assigned) !== sessionId(key)) reject(run, `opens ${entry} for ${sessionId(key)}, but it is assigned to ${sessionId(assigned)}`);
}

function open(run: Realization, step: StepOf<"open">): ConcreteFrontier | undefined {
  const scenario = run.scenario;
  const expected = scenario ? assertScenarioOpenAllowed(run, step) : undefined;
  if (!scenario) assertExtensionProvenance(run, step.provenance);
  const { entry, session: key } = step.open;
  const id = sessionId(key);
  assertNothingPending(run, `opens ${entry}`);
  const configuration = run.kernel.open(step.open);
  assertOpenAssignment(run, configuration, entry, key);
  const bound = expected ? bindScenarioOpen(run, expected, entry, configuration) : undefined;
  if (bound) harvestActiveStep(run);
  const previous = run.sessions.get(id);
  if (previous) recordDiscovered(run, previous.configuration);
  const owed = flush(run);
  if (owed) return owed;
  if (previous) recordUnobserved(run, id);
  const provenance = bound ? bound.provenance : (step.provenance ?? {});
  run.sessions.set(id, { key, configuration, targets: heldTargets(new Map(), run.kernel.representation.recognition, configuration), qualified: new Set() });
  run.trace.sessions.set(id, {
    instance: ++run.trace.nextSessionInstance, pendingObservations: new Set(), observedSinceMove: new Set(), everObserved: new Set(), pendingMoves: [],
    provenance, opening: { entry: frameOpening(run.model, configuration) }
  });
  if (bound) enterScenarioStep(run, id, bound);
  recordWitnesses(run, id);
  const leaves = run.kernel.observableLeaves(configuration);
  // The arrival has happened: what it owes waits, pending, for whatever is done next.
  if (leaves.length === 1) observe(run, id, provenance, leaves);
  return undefined;
}

/** What an arrival observes: what is already owed, and the one observable leaf of its subject. */
function arrivalTargets(run: Realization, owed: ReadonlySet<OccurrenceId>, configuration: Configuration, subjects: readonly OccurrenceId[]): ReadonlySet<OccurrenceId> {
  const leaves = run.kernel.observableLeaves(configuration).filter((leaf) => subjects.some((scope) => withinScope(configuration, leaf.id, scope)));
  return new Set([...owed, ...(leaves.length === 1 ? [leaves[0]!.id] : [])]);
}

function arrive(run: Realization, step: StepOf<"arrive">): ConcreteFrontier | undefined {
  const { subject } = step.arrive;
  const id = sessionId(step.arrive.session);
  const session = run.sessions.get(id);
  if (!session) return reject(run, `arrives at ${subject} in ${id}, which was never opened`);
  if (!run.scenario) assertExtensionProvenance(run, step.provenance);
  assertNothingPending(run, `arrives at ${subject}`);
  const next = run.scenario ? bindScenarioArrival(run, id, step) : undefined;
  const { configuration } = session;
  if (!next && !compositeOccurrences(configuration, subject).length) reject(run, `arrives at ${subject}, which is not current in ${id}`);
  const owed = flush(run, id);
  if (owed) return owed;
  const emission = emissionOf(run, id);
  if (next) {
    commitScenarioArrival(run, id, next);
    emission.provenance = next.provenance;
  }
  const subjects = next ? [next.subjectOccurrence] : compositeOccurrences(configuration, subject).map((item) => item.id);
  const targets = arrivalTargets(run, emission.pendingObservations, configuration, subjects);
  recordWitnesses(run, id);
  if (targets.size) observe(run, id, next ? next.provenance : (step.provenance ?? {}), leavesFor(run, id, targets));
  return undefined;
}

function activeObservableLeaf(run: Realization, id: string, configuration: Configuration, stay: StepOf<"observe">["observe"], active?: SessionStep): JourneyOccurrence {
  const leaf = run.kernel.observableLeaves(configuration).find((item) => item.id === stay.occurrence);
  if (!leaf || leaf.vertex !== stay.vertex || leaf.vertexOccurrence !== stay.vertexOccurrence) {
    reject(run, `observes ${stay.vertex} at ${stay.occurrence} (${stay.vertexOccurrence}), which is not an active observable State in ${id}`);
  }
  if (active && !withinScope(configuration, leaf!.id, active.subjectOccurrence)) {
    reject(run, `observes ${stay.vertex} outside the active Scenario subject ${active.step.subject} (${active.subjectOccurrence})`);
  }
  return leaf!;
}

function observeExplicit(run: Realization, step: StepOf<"observe">): ConcreteFrontier | undefined {
  const stay = step.observe;
  const id = sessionId(stay.session);
  const session = run.sessions.get(id);
  if (!session) return reject(run, `observes ${stay.vertex} in ${id}, which was never opened`);
  if (!run.scenario) assertExtensionProvenance(run, step.provenance);
  assertNoRequiredPending(run, `observes ${stay.vertex}`);
  const active = run.scenario ? activeStep(run, id, stay.vertex) : undefined;
  if (active) assertScenarioMoveProvenance(run, step.provenance, active.step);
  const leaf = activeObservableLeaf(run, id, session.configuration, stay, active);
  const owed = flush(run, id);
  if (owed) return owed;
  const emission = emissionOf(run, id);
  const targets = new Set(emission.pendingObservations);
  if (!emission.observedSinceMove.has(leaf.vertexOccurrence)) targets.add(leaf.id);
  recordWitnesses(run, id);
  return targets.size ? observe(run, id, active ? active.provenance : (step.provenance ?? emission.provenance), leavesFor(run, id, targets)) : undefined;
}

/** The offered candidate the Graph permits now. `limited` marks one this implementation cannot perform at all. */
function permittedCandidate(run: Realization, id: string, configuration: Configuration, step: StepOf<"move">, candidate: Candidate | undefined): Readonly<{ candidate: Candidate; limited: boolean }> {
  const at = `${step.move.edge} at ${step.move.source}`;
  if (!candidate) reject(run, `${at} is not a current supported candidate in ${id}`);
  const others = sessionBlockers(run).filter((item) => item.id !== id);
  const otherConstraint = others.find((item) => item.blocker.kind === "constraint");
  if (otherConstraint) reject(run, `${at} is proposed while ${otherConstraint.blocker.description} is active`);
  const denial = run.kernel.denialFor(configuration, candidate!);
  if (denial?.kind === "constraint") reject(run, `${at} is proposed while ${denial.description} is active`);
  if (denial?.kind === "not-offered") reject(run, `${at} is not a current supported candidate in ${id}`);
  const otherRequired = others.find((item) => item.blocker.kind === "required");
  if (otherRequired) reject(run, `${step.move.edge} is proposed while ${otherRequired.blocker.description} is not taken`);
  if (denial?.kind === "required") reject(run, `${step.move.edge} is proposed while ${denial.description} is not taken`);
  return { candidate: candidate!, limited: denial?.kind === "unsupported" };
}

/** A movement that could be resolved and not executed is refused before anything is recorded for it. */
function assertExecutable(run: Realization, before: Configuration, candidate: Candidate): void {
  if (candidate.supported) return;
  unsupported(run.scenario
    ? `Blocked at ${journeyOccurrence(before, candidate.source).journey} (${candidate.source}): ${candidate.edge}: ${candidate.reason}`
    : candidate.reason ?? "unsupported movement");
}

function assertSessionAssignment(run: Realization, id: string, configuration: Configuration, edge: Id): void {
  const active = activeJourneys(configuration).map((item) => item.id);
  if (!active.length) return;
  const assigned = sessionId(assignmentFor(run.model, configuration, active, edge));
  if (assigned !== id) reject(run, `moves ${edge} for ${id}, but it is assigned to ${assigned}`);
}

function recordScopeLeft(run: Realization, resolved: Parameters<typeof scopeLeftBy>[0], offered: readonly Candidate[], scenario?: ScenarioMove): void {
  const prefix = scenario ? scenario.active.step.step : run.trace.proposal;
  run.trace.scopeLeft.push(...scopeLeftBy(resolved, offered, scenario?.classification).map((entry) => `${prefix}: ${describeOmitted(entry)}`));
}

/** A proposed movement that the Graph permits, this binding executes and any active Scenario Step allows. */
type Authorized = Readonly<{ id: string; session: SessionState; offered: readonly Candidate[]; candidate: Candidate; scenario?: ScenarioMove }>;

function authorizeMove(run: Realization, step: StepOf<"move">): Authorized {
  const id = sessionId(step.session);
  const session = run.sessions.get(id);
  if (!session) return reject(run, `moves in ${id}, which was never opened`);
  if (!run.scenario) assertExtensionProvenance(run, step.provenance);
  const before = session.configuration;
  const offered = run.kernel.candidates(before);
  // An untyped extension can leave out the stay a move is taken from; such a reference names no candidate.
  const key = step.move.from?.scope && candidateKey(step.move);
  const { candidate, limited } = permittedCandidate(run, id, before, step, offered.find((item) => candidateKey(item) === key));
  const scenario = run.scenario ? prepareScenarioMove(run, id, step, before, candidate) : undefined;
  if (limited) reject(run, `${step.move.edge} at ${step.move.source} is not a current supported candidate in ${id}`);
  assertExecutable(run, before, candidate);
  return { id, session, offered, candidate, scenario };
}

/** What has to be observed or identified before a movement: what waits for a checkpoint, and where it is taken from. */
function owedBeforeMove(run: Realization, id: string, candidate: Candidate, before: Configuration): ConcreteFrontier | undefined {
  const owed = flush(run, id);
  if (owed) return owed;
  const source = arrivalInAncestry(run.model, before, [before.journeys.get(candidate.source)!], requestRequirements(run, id));
  if (source) return { session: run.sessions.get(id)!.key, ...source };
  // A required exit continuation follows its exit with no stable configuration between them to observe.
  return candidate.required ? undefined : flushBeforeMove(run, id, candidate, before);
}

function move(run: Realization, step: StepOf<"move">): ConcreteFrontier | undefined {
  const { id, session, offered, candidate, scenario } = authorizeMove(run, step);
  const before = session.configuration;
  const owed = owedBeforeMove(run, id, candidate, before);
  if (owed) return owed;
  if (scenario) recordScenarioExclusions(run, id, before, scenario);
  // The one authoritative application of this relationship: everything after it reads the movement it resolved.
  const resolved = run.kernel.take(before, candidate);
  if (scenario) advanceSubject(run, id, resolved);
  for (const item of offered) run.trace.discovered.add(item.edge);
  recordScopeLeft(run, resolved, offered, scenario);
  if (resolved.entered.length) assertSessionAssignment(run, id, resolved.after, candidate.edge);
  // What the movement establishes is kept now, while the information it was resolved with is still the current one.
  session.configuration = resolved.after;
  session.targets = heldTargets(session.targets, run.kernel.representation.recognition, before, resolved.after);
  recordWitnesses(run, id);
  recordMove(run, id, resolved, scenario ? scenario.active.provenance : (step.provenance ?? {}), scenario?.basis);
  return undefined;
}
