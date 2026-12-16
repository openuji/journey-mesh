// Emission of what the verified steps made of the experience: State checkpoints, movements, openings and history, one
// instruction at a time, from the resolved movement or the observed leaves alone. A stay that still lacks a member
// identity is history and no instruction, so what is emitted is what can be lowered.
import type { JourneySourceReferences } from "@journey-mesh/execution-model";

import { unsupported } from "../errors.js";
import { journeyOccurrence, journeyPath, nestedIn, type CompositeOccurrence, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../graph/configuration.js";
import { awaitsMember } from "../instruction.js";
import type { UjgModel } from "../model/model.js";
import type { EligibilityBasis } from "../modules/condition.js";
import type { Id } from "../modules/core.js";
import { entryBindingsOf } from "../modules/entry-binding.js";
import { unverifiedRetention } from "./evidence.js";
import { arrivalInAncestry } from "./frontier.js";
import { instructionFor } from "./instructions.js";
import type { Candidate } from "./kernel.js";
import { configurationOf, emissionOf, type Realization, type ReplayedInstruction, type SessionEmission } from "./realization.js";
import { heldRequirements, recordWitnesses } from "./verify-scenario.js";
import { checkpoint, type ResolvedMove } from "./walk.js";

export const leavesFor = (run: Realization, id: string, ids: ReadonlySet<OccurrenceId>): readonly JourneyOccurrence[] =>
  run.kernel.observableLeaves(configurationOf(run, id)).filter((leaf) => ids.has(leaf.id));

/**
 * Observes one checkpoint, whole or not at all: while a stay of it lacks a member identity nothing of it counts as
 * observed, its leaves stay owed and the unobserved stay, returned, is where a page would be read for the identity.
 */
export function observe(run: Realization, id: string, provenance: JourneySourceReferences, leaves: readonly JourneyOccurrence[]): ReplayedInstruction | undefined {
  if (run.trace.frontier) return;
  recordWitnesses(run, id);
  const emission = emissionOf(run, id);
  const { trace } = run;
  const point = checkpoint(configurationOf(run, id), trace.checkpoints, leaves, emission.observed);
  const due = point.observations.map(({ occurrence, entry, journey: _journey, continuity, ...stay }) => ({ continuity, stay, item: {
    instruction: { kind: "state" as const, ...stay }, occurrence, entry, checkpoint: point.index, session: run.sessions.get(id)!.key,
    references: { ...provenance, ...run.stamp, proposal: trace.proposal, occurrenceId: occurrence, checkpoint: String(point.index) }
  } }));
  const waiting = due.find(({ item }) => awaitsMember(run.model.graph, item.instruction));
  if (waiting) {
    for (const leaf of leaves) emission.pendingObservations.add(leaf.id);
    return (emission.last = { ...waiting.item, ...openingOf(emission, waiting.item.entry) });
  }
  trace.checkpoints++;
  for (const { continuity, stay, item } of due) {
    emission.last = { ...item, ...opening(emission, item.entry) };
    trace.instructions.push(emission.last);
    emission.observedSinceMove.add(stay.vertexOccurrence);
    emission.everObserved.add(stay.vertexOccurrence);
    trace.history.push({ session: id, instruction: item.instruction, occurrence: item.occurrence, observed: { checkpoint: point.index, continuity } });
  }
  emission.pendingObservations.clear();
  if (point.observations.length) settlePendingMoves(run, id, trace.instructions.length - 1);
  trace.unverifiedRetention.push(...unverifiedRetention(point));
}

/** What is owed is observed before anything passes it. What cannot be observed yet ends the resolution here. */
function settle(run: Realization, id: string, provenance: JourneySourceReferences, leaves: readonly JourneyOccurrence[]): void {
  const waiting = observe(run, id, provenance, leaves);
  if (!waiting) return;
  const configuration = configurationOf(run, id);
  const stay = journeyOccurrence(configuration, waiting.occurrence);
  run.trace.frontier = { session: waiting.session, ...arrivalInAncestry(run.model, configuration, [stay], heldRequirements(run, id))! };
}

/** The published provenance of a member crossing or an entry selection. */
function concreteProvenance({ from, targetMember: destination, toEntry: selectedEntry, arrivals, established }: Candidate): JourneySourceReferences {
  return from.member || destination || arrivals || established !== undefined
    ? { concrete: JSON.stringify({ from, destination, selectedEntry, arrivals }) } : {};
}

function guardProvenance(candidate: Candidate, basis?: EligibilityBasis): JourneySourceReferences {
  if (candidate.guard === undefined) return {};
  return {
    guardCondition: candidate.guard,
    ...(candidate.conditionSets.length ? { conditionSets: candidate.conditionSets } : {}),
    ...(basis === undefined ? {} : { eligibilityBasis: basis })
  };
}

/** The instruction, history and check move of an applied movement, and what it now owes the next checkpoint. */
export function recordMove(run: Realization, id: string, resolved: ResolvedMove, provenance: JourneySourceReferences, basis?: EligibilityBasis): void {
  const { candidate } = resolved;
  const emission = emissionOf(run, id);
  const { trace } = run;
  const session = run.sessions.get(id)!.key;
  const planned = instructionFor(run.model.graph, resolved);
  const instructionIndex = trace.instructions.length;
  const references: JourneySourceReferences = Object.freeze({
    ...provenance, ...guardProvenance(candidate, basis), ...run.stamp, proposal: trace.proposal, occurrenceId: planned.occurrence
  });
  emission.last = { ...planned, session, references: { ...references, ...concreteProvenance(candidate) }, ...opening(emission, planned.entry) };
  trace.instructions.push(emission.last);
  const { entered, retained, removed, invocationReturn } = resolved;
  trace.history.push({ session: id, instruction: planned.instruction, occurrence: planned.occurrence, lifecycle: { entered, retained, removed, ...(invocationReturn ? { invocationReturn } : {}) } });
  emission.pendingMoves.push(trace.moves.length);
  trace.moves.push({
    ref: `m${trace.moves.length}`, proposalIndex: trace.proposalIndex, proposal: trace.proposal,
    sessionInstance: emission.instance, session, edge: candidate.edge, source: candidate.source,
    sourceVertex: candidate.from.vertexOccurrence, entry: planned.entry, instructionIndex, references,
    ...(invocationReturn ? { invocationReturn } : {})
  });
  queuePostMoveObservations(run, emission, resolved);
  if (emission.observedSinceMove.size) emission.observed = resolved.before;
  emission.observedSinceMove.clear();
  emission.provenance = provenance;
}

/** What a movement makes required: the one leaf it entered, and the source stay an invocation returns to. */
function queuePostMoveObservations(run: Realization, emission: SessionEmission, resolved: ResolvedMove): void {
  const leavesAfter = run.kernel.observableLeaves(resolved.after);
  const live = new Set(leavesAfter.map((leaf) => leaf.id));
  for (const id of [...emission.pendingObservations]) if (!live.has(id)) emission.pendingObservations.delete(id);
  const entered = leavesAfter.filter((leaf) => resolved.entered.includes(leaf.id));
  if (entered.length === 1) emission.pendingObservations.add(entered[0]!.id);
  if (resolved.invocationReturn) {
    const resumed = leavesAfter.find((leaf) => leaf.vertexOccurrence === resolved.invocationReturn!.source);
    if (resumed) emission.pendingObservations.add(resumed.id);
  }
}

/** Before a movement that is not required: what waits for a checkpoint, and the source stay it is taken from. */
export function flushBeforeMove(run: Realization, id: string, candidate: Candidate, before: Configuration): void {
  const emission = emissionOf(run, id);
  const targets = new Set(emission.pendingObservations);
  const sourceLeaf = run.kernel.observableLeaves(before).find((leaf) => leaf.id === candidate.source);
  if (sourceLeaf && !emission.observedSinceMove.has(sourceLeaf.vertexOccurrence)) targets.add(sourceLeaf.id);
  if (targets.size) return settle(run, id, emission.provenance, leavesFor(run, id, targets));
  recordWitnesses(run, id);
  settleInvocationReturns(run, id);
}

/** Pending required checkpoints (and invocation-return survival) before another session acts or a proposal finishes. */
export function flush(run: Realization, except?: string): void {
  for (const [id, emission] of run.trace.sessions) {
    if (id === except) continue;
    if (emission.pendingObservations.size) settle(run, id, emission.provenance, leavesFor(run, id, emission.pendingObservations));
    else settleInvocationReturns(run, id);
  }
}

/** Establish from Graph lifecycle whether each pending invocation return's resumed stay survived at a stable observable configuration. */
export function settleInvocationReturns(run: Realization, id: string): void {
  const { pendingMoves } = emissionOf(run, id);
  const configuration = configurationOf(run, id);
  if (!pendingMoves.length || !run.kernel.observableLeaves(configuration).length) return;
  const stays = new Set([...configuration.journeys.values()].map((item) => item.vertexOccurrence));
  for (const move of pendingMoves.map((index) => run.trace.moves[index]!)) {
    if (move.invocationReturn && move.invocationReturn.sourceCurrent === undefined) {
      move.invocationReturn = { ...move.invocationReturn, sourceCurrent: stays.has(move.invocationReturn.source) };
    }
  }
}

/** What the State checkpoint ending at `atInstruction` anchors for the movements since the previous checkpoint. */
function settlePendingMoves(run: Realization, id: string, atInstruction: number): void {
  const emission = emissionOf(run, id);
  for (const move of emission.pendingMoves.map((index) => run.trace.moves[index]!)) move.atInstruction = atInstruction;
  settleInvocationReturns(run, id);
  emission.pendingMoves.length = 0;
}

export function recordUnobserved(run: Realization, id: string): void {
  const emission = emissionOf(run, id);
  const configuration = configurationOf(run, id);
  const leaves = run.kernel.observableLeaves(configuration)
    .filter((leaf) => !emission.everObserved.has(leaf.vertexOccurrence))
    .sort((left, right) => journeyPath(configuration, left.id).localeCompare(journeyPath(configuration, right.id)));
  for (const leaf of leaves) {
    const dedup = `${emission.instance}:${leaf.vertexOccurrence}`;
    if (run.trace.seenUnobserved.has(dedup)) continue;
    run.trace.seenUnobserved.add(dedup);
    run.trace.unobserved.push(`${leaf.journey} at ${leaf.vertex} (${leaf.id}): active sibling not observed`);
  }
}

/** What the session's next operation opens: its first one after an independent arrival opens the frame entry. */
const openingOf = ({ opening }: SessionEmission, entry: Id): Pick<ReplayedInstruction, "opensEntry" | "entryOpening"> =>
  opening?.entry === undefined ? { opensEntry: false } : { opensEntry: true, ...(opening.entry === entry ? {} : { entryOpening: opening.entry }) };

/** The same, for an operation that is emitted and so performs that opening. */
function opening(emission: SessionEmission, entry: Id): Pick<ReplayedInstruction, "opensEntry" | "entryOpening"> {
  const made = openingOf(emission, entry);
  emission.opening = undefined;
  return made;
}

const hasBinding = (model: UjgModel, entry: Id) => entryBindingsOf(model.entryBinding, entry).length > 0;

/**
 * The entry an independent arrival opens: the outermost bound entry, descending only through CompositeStates with a
 * single child. Several children with bound entries and no bound frame name no opening: that is unsupported, never a
 * choice by order. Without any binding, nothing opens and the initial state is a declared precondition of the run.
 */
export function frameOpening(model: UjgModel, configuration: Configuration): Id | undefined {
  const root = [...configuration.journeys.values()].find((item) => item.parentScope === undefined);
  if (root) return openingFrom(model, configuration, root.id);
  return openingIn(model, configuration, [...configuration.composites.values()].find((item) => item.parentJourney === undefined)!);
}

function openingFrom(model: UjgModel, configuration: Configuration, id: string): Id | undefined {
  const occurrence = journeyOccurrence(configuration, id);
  if (hasBinding(model, occurrence.entry)) return occurrence.entry;
  const composite = configuration.composites.get(occurrence.vertexOccurrence);
  return composite ? openingIn(model, configuration, composite) : undefined;
}

function openingIn(model: UjgModel, configuration: Configuration, composite: CompositeOccurrence): Id | undefined {
  if (composite.children.length === 1) return openingFrom(model, configuration, composite.children[0]);
  const bound = nestedIn(configuration, composite.id).journeys.map((id) => journeyOccurrence(configuration, id).entry).filter((entry) => hasBinding(model, entry));
  if (bound.length) unsupported(`${composite.composite} has several children with EntryBindings (${[...new Set(bound)].join(", ")}) and no bound frame entry; the entry to open must be explicit`);
  return undefined;
}
