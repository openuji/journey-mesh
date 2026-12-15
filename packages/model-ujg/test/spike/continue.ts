// Step 4 — Minimal deferred realization / incremental continuation adapter (test-local only).
// Tests whether an established `Configuration` can continue past a `Frontier` without calling
// `open()` again or reconstructing its preceding path, while keeping `Configuration.structure`
// and `createKernel()`'s captured `Representation` synchronized and validating each intermediate
// refinement boundary independently.
import { isDeepStrictEqual } from "node:util";
import { canonicalJson } from "@journey-mesh/core";

import { UjgCompileError } from "../../src/errors.js";
import { candidateRef } from "../../src/graph/candidates.js";
import { arrivalMembers, expectedDestinations, selectedEntries } from "../../src/graph/concrete.js";
import { invokingSource, sealed, withinScope, withJourney, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../../src/graph/configuration.js";
import { collectionOf } from "../../src/graph/model.js";
import { keyOf, sameKey, sameScope, scopeOf, type ConcreteMember } from "../../src/graph/position.js";
import type { OpenRef } from "../../src/graph/scope.js";
import type { UjgModel } from "../../src/model/model.js";
import { emptyConditionContext, type ConditionContext } from "../../src/modules/condition.js";
import { qualifyingMembers, type Recognition } from "../../src/modules/observability.js";
import { subjectAfter } from "../../src/planner/authority.js";
import { describeFrontier, type Frontier } from "../../src/planner/frontier.js";
import type { KernelView } from "../../src/planner/kernel.js";
import type { MemberRequirement } from "../../src/planner/members.js";
import type { PathProposal, ProposedStep, SessionKey } from "../../src/planner/resolver.js";
import type { Representation, RepresentationInput } from "../../src/representation.js";
import type { JourneySourceReferences } from "@journey-mesh/execution-model";
import { defaultMaxMoves, resolve, type ResolutionOutcome, type Selection, type TakenStep } from "./resolver.js";

/** One established incremental resolution state: `configuration.structure` and `kernel.representation` stay paired. */
export type IncrementalState = Readonly<{
  configuration: Configuration;
  representation: RepresentationInput;
  kernel: KernelView;
}>;

export type ValidationStats = Readonly<{
  representationChecks: number;
  monotonicityEntriesChecked: number;
  staysChecked: number;
  compositesChecked: number;
  invocationsChecked: number;
  unsolicitedArrivalChecks: number;
}>;

export type BoundArrival = Readonly<{ stayId: OccurrenceId; member: ConcreteMember }>;

export type RefineOutcome =
  | Readonly<{ ok: true; state: IncrementalState; stats: ValidationStats; bound?: BoundArrival }>
  | Readonly<{ ok: false; reason: string; stats: ValidationStats }>;

const hasAllCanonical = (previous: readonly unknown[] = [], next: readonly unknown[] = []): Readonly<{ ok: boolean; checked: number }> => {
  if (!previous.length) return { ok: true, checked: 0 };
  const nextSet = new Set(next.map((item) => canonicalJson(item)));
  let checked = 0;
  for (const item of previous) {
    checked++;
    if (!nextSet.has(canonicalJson(item))) return { ok: false, checked };
  }
  return { ok: true, checked };
};

/** Previously established structure and recognition facts may only be preserved or extended, never dropped or rewritten. */
export function checkMonotonic(previous: RepresentationInput, next: RepresentationInput): Readonly<{ error?: string; checked: number }> {
  const pairs: readonly (readonly [string, readonly unknown[] | undefined, readonly unknown[] | undefined])[] = [
    ["structure.members", previous.structure?.members, next.structure?.members],
    ["structure.movements", previous.structure?.movements, next.structure?.movements],
    ["structure.arrivals", previous.structure?.arrivals, next.structure?.arrivals],
    ["structure.selections", previous.structure?.selections, next.structure?.selections],
    ["recognition", previous.recognition, next.recognition]
  ];
  let checked = 0;
  for (const [label, before, after] of pairs) {
    const res = hasAllCanonical(before, after);
    checked += res.checked;
    if (!res.ok) return { error: `Refinement dropped or altered an established ${label} entry`, checked };
  }
  return { checked };
}

function checkStayPreserved(
  model: UjgModel,
  before: Configuration,
  refined: Configuration,
  recognition: Recognition,
  prev: JourneyOccurrence,
  bound?: BoundArrival
): Readonly<{ error?: string; invocationChecked: boolean }> {
  const curr = refined.journeys.get(prev.id);
  if (!curr) return { error: `Journey occurrence ${prev.id} disappeared during refinement`, invocationChecked: false };
  const { member: prevMember, ...prevRest } = prev;
  const { member: currMember, ...currRest } = curr;
  if (!isDeepStrictEqual(currRest, prevRest)) return { error: `Journey occurrence ${prev.id} identity/state/entry/origin changed during refinement`, invocationChecked: false };
  if (bound && prev.id === bound.stayId) {
    if (prevMember !== undefined || !sameKey(currMember, bound.member)) return { error: `Waiting arrival stay ${prev.id} did not bind expected member ${bound.member.key}`, invocationChecked: false };
  } else if (!sameKey(currMember, prevMember)) {
    return { error: `Non-target stay ${prev.id} changed its concrete member during refinement`, invocationChecked: false };
  }
  if (currMember !== undefined) {
    const col = collectionOf(model.graph, curr.vertex);
    const scope = scopeOf(refined, curr);
    const rec = col && recognition.find((item) => item.collection === col.id && sameScope(item.scope, scope));
    if (rec?.complete && !rec.members.some((item) => item.key === currMember.key)) {
      return { error: `Occupied member ${currMember.key} of ${col!.id} is absent from complete recognition`, invocationChecked: false };
    }
  }
  if (curr.invokedFrom === undefined) return { invocationChecked: false };
  const prevSrc = invokingSource(before, prev);
  const currSrc = invokingSource(refined, curr);
  if (!prevSrc || !currSrc || prevSrc.id !== currSrc.id || prevSrc.vertexOccurrence !== currSrc.vertexOccurrence) {
    return { error: `Invocation origin of ${prev.id} broke during refinement`, invocationChecked: true };
  }
  return { invocationChecked: true };
}

/** Independent stay-by-stay preservation check between `before` and `refined` (outside `apply()` / `replay()`). */
export function verifyRefinedConfiguration(
  model: UjgModel,
  before: Configuration,
  refined: Configuration,
  recognition: Recognition,
  bound?: BoundArrival
): Readonly<{ error?: string; staysChecked: number; compositesChecked: number; invocationsChecked: number }> {
  let staysChecked = 0;
  let compositesChecked = 0;
  let invocationsChecked = 0;
  const fail = (error: string) => ({ error, staysChecked, compositesChecked, invocationsChecked });
  if (refined.next !== before.next) return fail(`Allocation counter changed (${before.next} -> ${refined.next})`);
  if (refined.journeys.size !== before.journeys.size) return fail("Journey occurrence count changed during refinement");
  if (refined.composites.size !== before.composites.size) return fail("Composite occurrence count changed during refinement");

  for (const [id, prev] of before.composites) {
    compositesChecked++;
    if (!isDeepStrictEqual(refined.composites.get(id), prev)) return fail(`Composite occurrence ${id} changed during refinement`);
  }
  for (const prev of before.journeys.values()) {
    staysChecked++;
    const res = checkStayPreserved(model, before, refined, recognition, prev, bound);
    if (res.invocationChecked) invocationsChecked++;
    if (res.error) return fail(res.error);
  }
  return { staysChecked, compositesChecked, invocationsChecked };
}

type FrontierStep = Readonly<{ draft: Configuration; bound?: BoundArrival; error?: string }>;

function bindArrival(before: Configuration, draft: Configuration, nextRep: Representation, frontier: Extract<Frontier, { kind: "arrival" }>): FrontierStep {
  const waiting = [...before.journeys.values()].filter((stay) =>
    stay.status === "active" && stay.member === undefined && stay.entry === frontier.entry
    && stay.vertex === frontier.vertex && sameScope(scopeOf(before, stay), frontier.scope));
  if (waiting.length !== 1) return { draft, error: `Expected 1 waiting arrival stay at ${describeFrontier(frontier)}, found ${waiting.length}` };
  const target = waiting[0]!;
  const boundChild = [...before.journeys.values()].find((other) =>
    other.id !== target.id && other.member !== undefined && withinScope(before, other.id, target.id));
  if (boundChild) return { draft, error: `Descendant stay ${boundChild.id} already holds member ${boundChild.member!.key} under unidentified stay ${target.id}` };
  const members = arrivalMembers(nextRep.structure, frontier.entry, frontier.scope);
  if (members === undefined) return { draft, error: `No progress at ${describeFrontier(frontier)}: arrival member still unknown` };
  if (members.length !== 1) return { draft, error: members.length ? `Ambiguous arrival at ${describeFrontier(frontier)}: ${members.length} members supplied` : `${describeFrontier(frontier)} arrival is empty` };
  const member = members[0]!;
  return { draft: withJourney(draft, { ...target, member: keyOf(member) }), bound: { stayId: target.id, member } };
}

function applyFrontierProgress(before: Configuration, draft: Configuration, nextRep: Representation, frontier: Frontier): FrontierStep {
  if (frontier.kind === "entering") {
    const dest = expectedDestinations(nextRep.structure, frontier.source, frontier.transition, frontier.direction);
    if (dest === undefined) return { draft, error: `No progress at ${describeFrontier(frontier)}: destinations still unknown` };
    return dest.length ? { draft } : { draft, error: `${describeFrontier(frontier)} resolved to empty destinations` };
  }
  if (frontier.kind === "selection") {
    const entries = selectedEntries(nextRep.structure, frontier.source, frontier.selector);
    if (entries === undefined) return { draft, error: `No progress at ${describeFrontier(frontier)}: entry selection still unknown` };
    return entries.length === 1 ? { draft } : { draft, error: `${describeFrontier(frontier)} must select exactly 1 entry, got ${entries.length}` };
  }
  if (frontier.kind === "objective") {
    const qual = qualifyingMembers(nextRep.recognition, frontier.collection, frontier.scope, frontier.locators);
    return qual.status === "unknown" ? { draft, error: `No progress at ${describeFrontier(frontier)}: collection still unrecognized` } : { draft };
  }
  return bindArrival(before, draft, nextRep, frontier);
}

/** Reject unsolicited arrival facts targeting another currently unidentified stay (would diverge from a fresh open/apply). */
function findUnsolicitedArrival(model: UjgModel, draft: Configuration, nextRep: Representation): Readonly<{ error?: string; checked: number }> {
  let checked = 0;
  for (const stay of draft.journeys.values()) {
    if (stay.status !== "active" || stay.member !== undefined || !collectionOf(model.graph, stay.vertex)) continue;
    checked++;
    if (arrivalMembers(nextRep.structure, stay.entry, scopeOf(draft, stay)) !== undefined) {
      return { error: `Unsolicited arrival supplied for non-frontier unidentified stay ${stay.id} (${stay.entry})`, checked };
    }
  }
  return { checked };
}

/**
 * Refine an established `Configuration` with `nextInput` at `frontier`.
 * Because `createKernel()` captures `representation` for its lifetime (`planner/kernel.ts:41-42`),
 * this builds a paired `KernelView` via `makeKernel(nextInput)` and seals a shallow-copied
 * `Configuration` referencing `nextKernel.representation.structure` (and binding the single
 * authorized member when `frontier.kind === "arrival"`).
 */
export function refineConfiguration(
  model: UjgModel,
  state: IncrementalState,
  frontier: Frontier,
  nextInput: RepresentationInput,
  makeKernel: (input: RepresentationInput) => KernelView
): RefineOutcome {
  let representationChecks = 0;
  let monotonicityEntriesChecked = 0;
  let staysChecked = 0;
  let compositesChecked = 0;
  let invocationsChecked = 0;
  let unsolicitedArrivalChecks = 0;
  const stats = (): ValidationStats => ({
    representationChecks, monotonicityEntriesChecked, staysChecked, compositesChecked, invocationsChecked, unsolicitedArrivalChecks
  });
  const fail = (reason: string): RefineOutcome => ({ ok: false, reason, stats: stats() });

  let nextKernel: KernelView;
  try {
    representationChecks++;
    nextKernel = makeKernel(nextInput);
  } catch (error) {
    if (error instanceof UjgCompileError) return fail(error.message);
    throw error;
  }
  const { representation: nextRep } = nextKernel;
  if (nextRep.disagreements.length) return fail(`Representation disagreement: ${nextRep.disagreements[0]}`);

  const mono = checkMonotonic(state.representation, nextInput);
  monotonicityEntriesChecked = mono.checked;
  if (mono.error) return fail(mono.error);

  const { configuration: before } = state;
  const baseDraft: Configuration = {
    journeys: new Map(before.journeys),
    composites: new Map(before.composites),
    next: before.next,
    structure: nextRep.structure
  };
  const progressed = applyFrontierProgress(before, baseDraft, nextRep, frontier);
  if (progressed.error) return fail(progressed.error);

  const unsolicited = findUnsolicitedArrival(model, progressed.draft, nextRep);
  unsolicitedArrivalChecks = unsolicited.checked;
  if (unsolicited.error) return fail(unsolicited.error);

  const refined = sealed(progressed.draft);
  const check = verifyRefinedConfiguration(model, before, refined, nextRep.recognition, progressed.bound);
  staysChecked = check.staysChecked;
  compositesChecked = check.compositesChecked;
  invocationsChecked = check.invocationsChecked;
  if (check.error) return fail(check.error);
  if (refined.structure !== nextKernel.representation.structure) return fail("Refined Configuration.structure is not synchronized with kernel.representation.structure");

  return { ok: true, state: { configuration: refined, representation: nextInput, kernel: nextKernel }, stats: stats(), ...(progressed.bound ? { bound: progressed.bound } : {}) };
}

export type AcquireFn = (
  frontier: Frontier,
  previous: RepresentationInput,
  configuration: Configuration
) => Readonly<{ representation: RepresentationInput; integrateCalls?: number }>;

export type RefinementRecord = Readonly<{
  stage: number;
  frontier: Frontier;
  before: Configuration;
  after: Configuration;
  previousInput: RepresentationInput;
  nextInput: RepresentationInput;
  stepsBefore: readonly ProposedStep[];
  movesBeforeCount: number;
  stats: ValidationStats;
  integrateCalls: number;
  bound?: BoundArrival;
}>;

export type IncrementalRunResult = Readonly<{
  outcome: Exclude<ResolutionOutcome, { kind: "progressed" }>;
  moves: readonly TakenStep[];
  proposal: PathProposal;
  configuration: Configuration;
  representation: RepresentationInput;
  refinements: readonly RefinementRecord[];
  refinementFailure?: string;
  initialOpenCalls: number;
  kernelCreations: number;
}>;

/**
 * Open once and drive `resolve()` incrementally across `selections`. On `{ kind: "missing" }`,
 * acquire additional concrete evidence, call `refineConfiguration()`, and resume directly from
 * the established `Configuration` and selection cursor without reopening or replaying prior moves.
 */
export function runIncremental(
  model: UjgModel,
  open: OpenRef & Readonly<{ session: SessionKey }>,
  selections: readonly Selection[],
  acquire: AcquireFn,
  options: Readonly<{
    initial?: RepresentationInput;
    name?: string;
    provenance?: JourneySourceReferences;
    subjectComposite?: string;
    context?: ConditionContext;
    requirements?: readonly MemberRequirement[];
    maxMoves?: number;
    maxRefinements?: number;
    makeKernel: (input: RepresentationInput) => KernelView;
  }>
): IncrementalRunResult {
  const initial = options.initial ?? {};
  const maxMoves = options.maxMoves ?? defaultMaxMoves;
  const maxRefinements = options.maxRefinements ?? 32;
  let state: IncrementalState = (() => {
    const kernel = options.makeKernel(initial);
    return { configuration: kernel.open(open), representation: initial, kernel };
  })();
  let kernelCreations = 1;
  let subject: OccurrenceId | undefined = options.subjectComposite
    ? [...state.configuration.composites.values()].find((c) => c.composite === options.subjectComposite)?.id
    : undefined;
  const provenance = options.provenance ? { provenance: options.provenance } : {};
  const steps: ProposedStep[] = [{ open, ...provenance }];
  const moves: TakenStep[] = [];
  const refinements: RefinementRecord[] = [];
  let index = 0;

  const finish = (outcome: Exclude<ResolutionOutcome, { kind: "progressed" }>, refinementFailure?: string): IncrementalRunResult => ({
    outcome, moves,
    proposal: Object.freeze({
      name: options.name ?? "incremental",
      steps: Object.freeze([...steps]),
      ...(outcome.kind === "missing" ? { frontier: { session: open.session, ...outcome.frontier } } : {})
    }),
    configuration: state.configuration,
    representation: state.representation,
    refinements,
    ...(refinementFailure ? { refinementFailure } : {}),
    initialOpenCalls: 1,
    kernelCreations
  });

  for (;;) {
    const selection: Selection = index < selections.length ? selections[index]! : { kind: "observe" };
    const outcome = resolve(model, state.configuration, selection, {
      kernel: state.kernel,
      ...(subject ? { subject } : {}),
      context: options.context ?? emptyConditionContext,
      requirements: options.requirements ?? []
    });
    if (outcome.kind === "progressed") {
      if (moves.length >= maxMoves) return finish({ kind: "invalid", code: "limit-exceeded", reason: `Exceeded ${maxMoves} moves` });
      moves.push({ role: outcome.role, candidate: outcome.candidate, ...(outcome.executionProblem ? { executionProblem: outcome.executionProblem } : {}) });
      steps.push({ move: candidateRef(outcome.candidate), session: open.session, ...provenance });
      state = { ...state, configuration: outcome.after };
      if (subject) subject = subjectAfter(state.configuration, outcome.candidate, subject);
      if (outcome.achieved) index++;
      continue;
    }
    if (outcome.kind === "fulfilled" && index < selections.length) {
      index++;
      continue;
    }
    if (outcome.kind === "missing") {
      if (refinements.length >= maxRefinements) return finish({ kind: "invalid", code: "limit-exceeded", reason: `Exceeded ${maxRefinements} refinements` });
      const acquired = acquire(outcome.frontier, state.representation, state.configuration);
      const refined = refineConfiguration(model, state, outcome.frontier, acquired.representation, (input) => {
        kernelCreations++;
        return options.makeKernel(input);
      });
      if (!refined.ok) return finish(outcome, refined.reason);
      refinements.push({
        stage: refinements.length,
        frontier: outcome.frontier,
        before: state.configuration,
        after: refined.state.configuration,
        previousInput: state.representation,
        nextInput: acquired.representation,
        stepsBefore: [...steps],
        movesBeforeCount: moves.length,
        stats: refined.stats,
        integrateCalls: acquired.integrateCalls ?? 0,
        ...(refined.bound ? { bound: refined.bound } : {})
      });
      state = refined.state;
      continue;
    }
    return finish(outcome);
  }
}
