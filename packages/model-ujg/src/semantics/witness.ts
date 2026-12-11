// Evidence of an expected semantic movement and of the observable configuration reached by replay.
import { candidateKey, type Candidate } from "./candidates.js";
import { bindingOf, isDestination, sameAddress, staysOf, type Address } from "./concrete.js";
import { activeJourneys, ancestry, invokingSource, journeyOccurrence, type Configuration, type JourneyOccurrence } from "./configuration.js";
import type { Movement } from "./movement.js";
import type { Observation, ResolvedMove } from "./walk.js";

export type ConcreteObjective = Readonly<{ edge: string; from: Address; to: Address; direction?: Candidate["direction"] }>;

function scopedStay(configuration: Configuration, { id, vertexOccurrence, vertex, journey, entry }: JourneyOccurrence) {
  const address = staysOf(configuration)[vertexOccurrence];
  if (!address) throw new Error(`Missing scoped address for stay ${vertexOccurrence}`);
  return { occurrence: id, stay: vertexOccurrence, journey, vertex, entry, address };
}

type ScopedStay = ReturnType<typeof scopedStay>;
/** Leaf or directly affected stay first, followed by its containing and invoking stays up to the root. */
type StayPath = readonly [current: ScopedStay, ...owners: ScopedStay[]];

function stayPath(configuration: Configuration, id: string): StayPath {
  const [current, ...owners] = ancestry(configuration, id);
  return [scopedStay(configuration, current), ...owners.map(owner => scopedStay(configuration, owner))];
}

export function checkpointWitness(configuration: Configuration, index: number, observation: Observation) {
  const { arrival, layout } = bindingOf(configuration)!;
  return { kind: "checkpoint" as const, revision: layout.revision, arrival, index, continuity: observation.continuity,
    lineage: stayPath(configuration, observation.occurrence) };
}

export function movementWitness({ candidate, before, after, invocationReturn }: Pick<ResolvedMove, "before" | "after" | "candidate" | "invocationReturn">, movement: Movement) {
  const { arrival, revision, from, to } = candidate.concrete!;
  const offering = journeyOccurrence(before, candidate.source);
  const source = stayPath(before, offering.id);
  const target = to && activeJourneys(after).find(stay => isDestination(before, movement, stay));
  const destination = target && stayPath(after, target.id);
  if (!sameAddress(source[0].address, from) || !sameAddress(destination?.[0].address, to)) throw new Error("Concrete movement disagrees with applied stays");
  const returned = invocationReturn && stayPath(after, invokingSource(after, offering)!.id);
  return { kind: "movement" as const, revision, arrival, edge: candidate.edge, key: candidateKey(candidate), source,
    ...(candidate.command && { command: candidate.command }), ...(candidate.direction && { direction: candidate.direction }), ...(destination && { destination }),
    ...(returned && { returned: { edge: invocationReturn!.edge, exit: invocationReturn!.exit, retained: returned } }) };
}

export type Witness = ReturnType<typeof movementWitness | typeof checkpointWitness>;
