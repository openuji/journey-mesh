// The primitives behind the kernel's surface. Graph authorization checks a producer's direct intent against the
// declared edge and the before-configuration; the binding's restrictions read the calculation; denials keep the
// kernel's precedence; footprint, application, evidence and the central D10 check all derive from the calculation.
import { isDeepStrictEqual } from "node:util";

import { unsupported } from "../../../src/document.js";
import type { UjgModel } from "../../../src/model/model.js";
import { candidateKey, type Candidate } from "../../../src/semantics/candidates.js";
import { journeyOccurrence, withinScope, type Configuration } from "../../../src/semantics/configuration.js";
import type { MoveDenial } from "../../../src/semantics/kernel.js";
import type { ResolvedMove } from "../../../src/semantics/walk.js";
import { discover, type KernelLike } from "../stage9a.js";
import { applyCalculation, calculate, invocations, sourceOf, type Calculation, type InvocationOutcome } from "./lifecycle.js";
import { producers, type Movement, type Producers, type World } from "./movement.js";

const entryKind = ({ model, candidate }: World) => model.entryTransitions.get(candidate.edge)?.kind;

/** Graph authorization: the edge that grounds each primitive (spec 219, 349, 397, 329, 311), with the candidate's declared ends. */
const grounds: { [K in Movement["kind"]]: (world: World, movement: Extract<Movement, { kind: K }>) => boolean } = {
  enter: ({ model, candidate }, { occurrence, vertex }) =>
    occurrence === candidate.source && vertex === candidate.target && !model.entryTransitions.has(candidate.edge) && model.vertices.get(vertex)?.kind !== "exit",
  exit: ({ model, before, candidate }, { occurrence, exit }) => occurrence === candidate.source && exit === candidate.target
    && model.transitions.get(candidate.edge)?.kind === "transition" && model.journeys.get(journeyOccurrence(before, occurrence).journey)!.exits.includes(exit),
  select: (world, { occurrence, vertex, entry }) => entryKind(world) === "composition"
    && occurrence === world.candidate.targetJourney && vertex === world.candidate.target && entry === world.candidate.toEntry,
  suspend: (world, { occurrence, edge, entry }) => entryKind(world) === "invoking"
    && occurrence === world.candidate.source && edge === world.candidate.edge && entry === world.candidate.toEntry,
  depart: (world, { occurrence, entry }) => entryKind(world) === "outgoing" && occurrence === world.candidate.source && entry === world.candidate.toEntry
};

const grounded = <K extends Movement["kind"]>(world: World, movement: Extract<Movement, { kind: K }>): boolean =>
  (grounds[movement.kind] as (world: World, movement: Extract<Movement, { kind: K }>) => boolean)(world, movement);

/** A binding restriction on an authorized calculation: why this binding cannot perform it, if it cannot. */
export type Restriction = (world: World, calculation: Calculation) => string | undefined;
const at = ({ candidate }: World) => `${candidate.edge} at ${candidate.source}`;
const outcomes = (calculation: Calculation, kind: InvocationOutcome["kind"]) => [...calculation.invocations].filter(([, outcome]) => outcome.kind === kind);

/** Stage 9a: re-entry only of a departed root Journey (tmp/stage9a.md §6); source-side cancellation stays refused (§4, §8). */
export const stage9a = {
  occupiedDestination: (world, { movement, departed }) => {
    if (movement?.kind !== "depart") return undefined;
    const destination = world.model.entries.get(movement.entry!)!.journey;
    const reentered = new Set(departed.filter((root) => root.parentScope === undefined).map((root) => root.id));
    const existing = [...world.before.journeys.values()].find((item) => item.journey === destination && !reentered.has(item.id));
    return existing && `${at(world)}: ${destination} already has occurrence ${existing.id}; only a fresh root occurrence or re-entry of a departed root Journey is supported`;
  },
  writesSuspendedSource: ({ before }, calculation) => {
    const [first] = outcomes(calculation, "sourceLeft");
    if (!first) return undefined;
    const [id, outcome] = first as [string, Extract<InvocationOutcome, { kind: "sourceLeft" }>];
    return `leaving suspended source ${outcome.source} while invocation ${journeyOccurrence(before, id).invokedFrom!.edge} (${id}) is active is not supported`;
  }
} satisfies Record<string, Restriction>;

/** Stage 9 also refuses cancellation by departure. */
export const stage9 = {
  cancelsInvocation: (world, calculation) => {
    const [first] = outcomes(calculation, "cancelled");
    return first && `${at(world)}: leaving active invocation ${journeyOccurrence(world.before, first[0]).invokedFrom!.edge} (${first[0]}) would cancel it; invocation cancellation is not supported`;
  },
  ...stage9a
} satisfies Record<string, Restriction>;

export type Options = Readonly<{ producers?: Producers; restrictions?: Readonly<Record<string, Restriction>> }>;
type Assessment = Readonly<{ candidate: Candidate; calculation: Calculation; unauthorized?: string }>;
/** A selected candidate's denial, or the assessment of the offered candidate it names. */
type Checked = Readonly<{ denial: MoveDenial; assessment?: undefined }> | Readonly<{ denial?: undefined; assessment: Assessment }>;

/** What a movement did to each invocation, read from the before- and after-configurations only. */
function observed(before: Configuration, after: Configuration, invoked: ReturnType<typeof invocations>[number]): string {
  const source = sourceOf(before, invoked);
  const resumed = after.journeys.get(source.id)?.vertexOccurrence === source.vertexOccurrence;
  const kept = after.journeys.get(invoked.id);
  if (kept) return resumed && kept.status === "active" && isDeepStrictEqual(kept.invokedFrom, invoked.invokedFrom) ? "preserved" : "altered";
  if (resumed) return "completed";
  return [...after.journeys.values()].some((item) => item.vertexOccurrence === invoked.invokedFrom.source) ? "altered" : "cancelled";
}

/** The central D10 check after application (tmp/stage9a.md §7): every active invocation ends as the calculation says. */
function assertInvocations(candidate: Candidate, before: Configuration, after: Configuration, calculation: Calculation): void {
  for (const invoked of invocations(before)) {
    const [expected, actual] = [calculation.invocations.get(invoked.id)!.kind, observed(before, after, invoked)];
    if (actual !== expected) unsupported(`${candidate.edge} at ${candidate.source} would leave invocation ${invoked.invokedFrom.edge} (${invoked.id}) ${actual}, not ${expected}`);
  }
}

/** Removed, entered and retained occurrences observed in the after-configuration; the return comes from the calculation. */
function evidence(candidate: Candidate, before: Configuration, after: Configuration, calculation: Calculation): ResolvedMove {
  const kept = (id: string) => before.journeys.get(id)?.vertexOccurrence === after.journeys.get(id)!.vertexOccurrence;
  const present = [...after.journeys.keys()];
  const [completed] = outcomes(calculation, "completed").map(([, outcome]) => outcome as Extract<InvocationOutcome, { kind: "completed" }>);
  return {
    candidate, before, after, removed: [...before.journeys.keys()].filter((id) => !after.journeys.has(id)), entered: present.filter((id) => !kept(id)),
    retained: present.filter(kept), ...(completed ? { invocationReturn: completed.invocationReturn } : {})
  };
}

export function createPrimitives(model: UjgModel, { producers: produce = producers, restrictions = stage9a }: Options = {}): KernelLike {
  /** A suspended source never originates a movement (spec 341). */
  const offered = (before: Configuration) => {
    const suspended = new Set(invocations(before).map((item) => item.invokedFrom.source));
    return discover(model, before).filter((candidate) => !suspended.has(candidate.sourceVertex));
  };
  const assess = (before: Configuration, candidate: Candidate): Assessment => {
    const world: World = { model, before, candidate };
    const movement = produce[candidate.rule](world);
    const calculation = calculate(world, movement);
    const unauthorized = movement
      ? (grounded(world, movement) ? undefined : `${at(world)}: the declared edge does not ground ${movement.kind} of ${movement.occurrence}`)
      : (candidate.supported ? `${at(world)}: no movement is stated for a supported candidate` : undefined);
    const restricted = candidate.supported ? Object.values(restrictions).reduce<string | undefined>((found, restriction) => found ?? restriction(world, calculation), undefined) : undefined;
    return { candidate: restricted === undefined ? candidate : { ...candidate, supported: false, reason: restricted }, calculation, ...(unauthorized ? { unauthorized } : {}) };
  };
  const find = (list: readonly Candidate[], candidate: Candidate) => list.find((item) => candidateKey(item) === candidateKey(candidate));
  /** Denial precedence of the kernel: Graph authorization, the binding's invocation scope (D10), support, required continuation. */
  function check(before: Configuration, candidate: Candidate): Checked {
    const list = offered(before);
    const canonical = find(list, candidate);
    if (!canonical) return { denial: { kind: "not-offered", reason: `Candidate ${candidate.edge} is not offered by the current configuration` } };
    const assessment = assess(before, canonical);
    if (assessment.unauthorized) return { denial: { kind: "not-offered", reason: assessment.unauthorized } };
    const outside = (item: Candidate) => invocations(before).find((invoked) => !withinScope(before, item.source, invoked.id));
    const scope = outside(canonical);
    if (scope) return { denial: { kind: "constraint", scope: scope.id, description: `invocation ${scope.invokedFrom.edge} (${scope.id})` } };
    if (!assessment.candidate.supported) return { denial: { kind: "unsupported", reason: assessment.candidate.reason! } };
    const required = list.filter((item) => item.required && !outside(item));
    if (new Set(required.map((item) => item.source)).size > 1) unsupported("Required exit continuations are pending at several sources; they have no defined order");
    return required.length && !find(required, canonical) ? { denial: { kind: "required", candidate: required[0], description: `the required exit continuation ${required[0].edge}` } } : { assessment };
  }
  return {
    candidates: (before) => offered(before).map((candidate) => assess(before, candidate).candidate),
    denialFor: (before, candidate) => check(before, candidate).denial,
    footprint(before, candidate) {
      const { calculation } = assess(before, candidate);
      return { reads: calculation.reads, writes: new Set([...calculation.writes, ...calculation.scheduled]) };
    },
    resolve(before, candidate) {
      const checked = check(before, candidate);
      if (checked.denial) throw new Error(`Candidate ${candidate.edge} at ${candidate.source} is denied: ${checked.denial.kind}`);
      const { candidate: canonical, calculation } = checked.assessment;
      const after = applyCalculation(before, calculation);
      assertInvocations(canonical, before, after, calculation);
      return evidence(canonical, before, after, calculation);
    }
  };
}
