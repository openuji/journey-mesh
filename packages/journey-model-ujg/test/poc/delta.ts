// The SemanticDelta both front-ends derive, and everything that consumes it: the validator, which grounds every
// consequence in the selected movement through declared Graph relations of the before-configuration; the atomic
// materializer on the existing deterministic allocator; footprints; evidence; and the denial the verdicts amount to.
// Internal relations only: nothing here is a UJG term, and occurrence identity stays consumer-defined.
import type { Id, ModelEntryTransition, UjgModel } from "../../src/model/model.js";
import { exitContinuations } from "../../src/semantics/candidates.js";
import { currentLeaves, journeyOccurrence, withJourney, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../../src/semantics/configuration.js";
import type { Footprint } from "../../src/semantics/footprint.js";
import { activateRoot, exitJourney, replaceVertex, selectVertex, type VertexChange } from "../../src/semantics/scope.js";
import type { InvocationReturn } from "../../src/semantics/walk.js";

export type Tuple = readonly string[];
/** Placeholder for an absent column, such as the origin of a root entry that is no invocation. */
export const none = "none";
/** `selectVertex` entry column of a movement that keeps the Journey's entry context. */
export const unchanged = "unchanged";

/** The delta vocabulary and its columns: the one source of every delta fact name. */
export const deltaVocabulary = {
  leave: ["occurrence", "via", "cause"],
  retain: ["occurrence"],
  selectVertex: ["journey", "vertex", "entry"],
  enterChild: ["journey", "entry"],
  suspend: ["vertexOccurrence", "via", "cause"],
  resume: ["vertexOccurrence", "via", "cause"],
  complete: ["journey", "exit", "via", "cause"],
  enterRoot: ["entry", "edge", "origin"],
  cancel: ["invocation", "via", "cause"],
  return: ["invocation", "edge", "source", "exit"],
  discard: ["journey", "edge", "via", "cause"],
  reads: ["journey"],
  writes: ["journey"],
  schedules: ["journey"]
} as const satisfies Record<string, readonly string[]>;

/** Direct intent beyond the delta: a movement within the source Journey to a declared target vertex. */
export const intentVocabulary = { moveTo: ["journey", "vertex", "edge"] } as const satisfies Record<string, readonly string[]>;

/** Verdicts kept apart from the delta: binding restrictions, Graph prohibitions, the binding's invocation scope, required continuations and integrity. */
export const verdictVocabulary = {
  unsupported: ["category", "occurrence", "other", "edge", "otherEdge"],
  prohibited: ["category", "occurrence"],
  deferred: ["invocation"],
  pendingRequired: ["journey", "edge", "child"],
  violation: ["category", "subject"]
} as const satisfies Record<string, readonly string[]>;

/** Provenance steps: the declared relation through which a consequence follows from its cause. */
export const via = {
  from: "the selected movement leaves or suspends its own source occurrence",
  to: "the selected movement's declared target is an exit owned by the source Journey",
  toEntry: "the selected movement replaces the current vertex of the sibling owning its toEntry",
  contained: "structurally nested in a left occurrence",
  orphaned: "a Journey occurrence whose current vertex is left and not re-entered",
  enclosing: "binding departure policy: a left child Journey occurrence leaves its CompositeState occurrence",
  cancelled: "consequence of a cancelled invocation",
  departed: "the invoked Journey occurrence is left before completion",
  sourceDeparted: "the retained source occurrence is left",
  returned: "the invocation completed through a declared local Transition into one of its own JourneyExits"
} as const;

/** Binding restriction categories in diagnostic priority: the first that applies names the denial. */
export const restrictionCategories = [
  "nestedInvocation", "entrySelector", "notSibling", "inactiveSibling", "guardedInvocation", "invocationEffect", "commandless",
  "commandContinuation", "noMaterialization", "stateCollection", "cancelsInvocation", "occupiedDestination", "writesSuspendedSource"
] as const;

export type DeltaKind = keyof typeof deltaVocabulary;
export type VerdictKind = keyof typeof verdictVocabulary;
export type Via = keyof typeof via;
export type RestrictionCategory = (typeof restrictionCategories)[number];
export type SemanticDelta = Readonly<Record<DeltaKind, readonly Tuple[]>>;
export type Verdicts = Readonly<Record<VerdictKind, readonly Tuple[]>>;
export type Selection = Readonly<{ edge: Id; source: OccurrenceId; direction?: "forward" | "backward"; child?: OccurrenceId }>;
export type Derivation = Readonly<{ delta: SemanticDelta; verdicts: Verdicts; iterations: number; facts: number }>;
export type FrontEnd = Readonly<{ name: string; derive(model: UjgModel, configuration: Configuration, selection: Selection): Derivation }>;

/** The selection a kernel candidate, or any wider record, makes: only the fields Graph semantics reads. */
export const selectionOf = (candidate: Selection): Selection => ({
  edge: candidate.edge, source: candidate.source,
  ...(candidate.direction ? { direction: candidate.direction } : {}), ...(candidate.child ? { child: candidate.child } : {})
});

export const selectionKey = (selection: Selection) => [selection.source, selection.edge, selection.direction ?? "", selection.child ?? ""].join(" ");

/** Both forms keep their rules as records of named rules; a rule set without some of them. */
export const without = <T>(rules: Readonly<Record<string, T>>, ...names: readonly string[]): Readonly<Record<string, T>> =>
  Object.fromEntries(Object.entries(rules).filter(([name]) => !names.includes(name)));

/** Facts of every kind of a vocabulary, from a lookup that may lack some kinds. */
export function factsOf<K extends string>(vocabulary: Readonly<Record<K, readonly string[]>>, lookup: (kind: K) => readonly Tuple[] | undefined): Readonly<Record<K, readonly Tuple[]>> {
  const facts = {} as Record<K, readonly Tuple[]>;
  for (const kind of Object.keys(vocabulary) as K[]) facts[kind] = [...(lookup(kind) ?? [])];
  return facts;
}

// ---------------------------------------------------------------------------------------------------------------
// Declared Graph relations of the selected movement, read from the validated model and the before-configuration.

export type World = Readonly<{ model: UjgModel; before: Configuration; selection: Selection; source?: JourneyOccurrence }>;

export const worldOf = (model: UjgModel, before: Configuration, selection: Selection): World =>
  ({ model, before, selection, ...(before.journeys.has(selection.source) ? { source: before.journeys.get(selection.source)! } : {}) });

const crossing = (from: Id, to: Id, vertex: Id, direction: Selection["direction"]) =>
  direction === "backward" ? (to === vertex ? from : undefined) : (from === vertex ? to : undefined);

/** The local vertex the selected edge declares as target from the source's current vertex: `to`, a crossing, or the member itself. */
export function localTarget(world: World): Id | undefined {
  const { model, selection, source } = world;
  if (!source) return undefined;
  const edge = model.journeys.get(source.journey)!.transitions.includes(selection.edge) ? model.transitions.get(selection.edge) : undefined;
  if (edge?.kind === "transition") return edge.from === source.vertex ? edge.to : undefined;
  if (edge?.kind === "adjacent") return crossing(edge.from, edge.to, source.vertex, selection.direction);
  const member = [...model.stateCollections.values()].some((item) => item.member === source.vertex && item.memberTransitions.includes(selection.edge));
  return member ? source.vertex : undefined;
}

/** The entry transition the source's current State offers as the selected edge. */
export function offered(world: World): ModelEntryTransition | undefined {
  const vertex = world.source && world.model.vertices.get(world.source.vertex);
  return vertex?.kind === "state" && vertex.toEntryTransitions.includes(world.selection.edge) ? world.model.entryTransitions.get(world.selection.edge) : undefined;
}

/** The sibling Journey occurrence owning the selected CompositionTransition's toEntry, in the source's CompositeState occurrence. */
export function sibling(world: World): JourneyOccurrence | undefined {
  const edge = offered(world);
  if (edge?.kind !== "composition" || world.source?.parentScope === undefined) return undefined;
  const owner = world.model.entries.get(edge.toEntry!)!.journey;
  return [...world.before.journeys.values()].find((item) => item.parentScope === world.source!.parentScope && item.journey === owner && item.id !== world.source!.id);
}

/** A declared local Transition (not an AdjacentTransition) of the occurrence's Journey from its current vertex into one of its own exits. */
export function declaredExit(model: UjgModel, occurrence: JourneyOccurrence, edge: Id, exit: Id): boolean {
  const journey = model.journeys.get(occurrence.journey)!;
  const transition = journey.transitions.includes(edge) ? model.transitions.get(edge) : undefined;
  return transition?.kind === "transition" && transition.from === occurrence.vertex && transition.to === exit && journey.exits.includes(exit);
}

/** Occurrences immediately inside `id`: a Journey's current vertex occurrence, or a CompositeState occurrence's children. */
export const insideOf = (configuration: Configuration, id: OccurrenceId): readonly OccurrenceId[] =>
  configuration.journeys.get(id) ? [configuration.journeys.get(id)!.vertexOccurrence] : configuration.composites.get(id)?.children ?? [];

export const encloses = (configuration: Configuration, scope: OccurrenceId, id: OccurrenceId): boolean =>
  insideOf(configuration, scope).some((inner) => inner === id || encloses(configuration, inner, id));

/** Continuations a parent Journey occurrence has pending: an exited child at the exit a continuation names. */
export function pendingAt(model: UjgModel, configuration: Configuration, parent: JourneyOccurrence): readonly Readonly<{ edge: Id; child: OccurrenceId }>[] {
  const scope = configuration.composites.get(parent.vertexOccurrence);
  if (!scope) return [];
  const exited = scope.children.map((id) => journeyOccurrence(configuration, id)).filter((child) => child.status === "exited");
  return exited.flatMap((child) => exitContinuations(model, parent.journey, scope.composite, child.vertex).map((edge) => ({ edge: edge.id, child: child.id })));
}

// ---------------------------------------------------------------------------------------------------------------
// Validation: selection, grounding, integrity.

export const problemCategories = [
  "undeclaredMovement", "suspendedOrigin", "ungroundedDeparture", "fabricatedCompletion", "fabricatedCancellation", "spuriousReturn",
  "ungroundedSuspension", "ungroundedEntry", "ungroundedDiscard", "leftAndRetained", "incompleteDeparture", "orphanedOccurrence", "invocationBreach"
] as const;
export type ProblemCategory = (typeof problemCategories)[number];
export type Problem = Readonly<{ category: ProblemCategory; kind: DeltaKind | "selection"; fact: Tuple }>;

type Grounded = (kind: DeltaKind, test: (fact: Tuple) => boolean) => boolean;
type Check = (world: World, fact: Tuple, grounded: Grounded, delta: SemanticDelta) => boolean;

const has = (delta: SemanticDelta, kind: DeltaKind, test: (fact: Tuple) => boolean) => delta[kind].some(test);
const invokedOrigin = (world: World, invocation: OccurrenceId) => world.before.journeys.get(invocation)?.invokedFrom;
export const reEntered = (delta: SemanticDelta, world: World, id: OccurrenceId) =>
  has(delta, "selectVertex", ([journey]) => journey === id) || (!invokedOrigin(world, id) && has(delta, "complete", ([journey]) => journey === id));

/** How a `leave` fact follows from its cause, per declared relation; a step without a check never grounds a departure. */
const leaveChecks: Readonly<Partial<Record<Via, Check>>> = {
  from: ({ before, selection }, [occurrence, , cause]) => cause === selection.edge && before.journeys.get(selection.source)?.vertexOccurrence === occurrence,
  toEntry: (world, [occurrence, , cause]) => {
    const target = sibling(world);
    return cause === world.selection.edge && target?.vertexOccurrence === occurrence && target.vertex !== world.model.entries.get(offered(world)!.toEntry!)!.state;
  },
  contained: ({ before }, [occurrence, , cause], grounded) =>
    insideOf(before, cause).includes(occurrence) && grounded("leave", ([left, , by]) => left === cause && by !== occurrence),
  orphaned: (world, [occurrence, , cause], grounded, delta) => world.before.journeys.get(occurrence)?.vertexOccurrence === cause
    && !reEntered(delta, world, occurrence) && grounded("leave", ([left, , by]) => left === cause && by !== occurrence),
  enclosing: ({ before }, [occurrence, , cause], grounded) =>
    before.journeys.get(cause)?.parentScope === occurrence && grounded("leave", ([left, , by]) => left === cause && by !== occurrence),
  cancelled: (world, [occurrence, , cause], grounded) => grounded("cancel", ([invocation, step]) => invocation === cause
    && (step === "departed" ? invokedOrigin(world, cause)?.source === occurrence : occurrence === cause))
};

const groundedReturn = (grounded: Grounded, invocation: OccurrenceId) => grounded("return", ([returned]) => returned === invocation);

/** How every other provenance-carrying or entering fact follows from the selected movement. */
const checks: Readonly<Record<Exclude<DeltaKind, "leave" | "retain" | "reads" | "writes" | "schedules">, Check>> = {
  complete: (world, [journey, exit, , cause]) =>
    cause === world.selection.edge && journey === world.selection.source && localTarget(world) === exit && world.model.journeys.get(world.source!.journey)!.exits.includes(exit),
  suspend: (world, [vertexOccurrence, , cause]) => cause === world.selection.edge && offered(world)?.kind === "invoking" && world.source?.vertexOccurrence === vertexOccurrence,
  resume: (world, [vertexOccurrence, , cause], grounded) => invokedOrigin(world, cause)?.source === vertexOccurrence && groundedReturn(grounded, cause),
  cancel: (world, [invocation, step, cause], grounded) => {
    const origin = invokedOrigin(world, invocation);
    const departed = step === "departed" ? invocation : step === "sourceDeparted" ? origin?.source : undefined;
    return origin !== undefined && cause === departed && grounded("leave", ([left, through]) => left === departed && through !== "cancelled");
  },
  return: (world, [invocation, edge, source, exit], grounded) => {
    const occurrence = world.before.journeys.get(invocation);
    return occurrence?.invokedFrom?.edge === edge && occurrence.invokedFrom.source === source && world.selection.source === invocation
      && declaredExit(world.model, occurrence, world.selection.edge, exit) && grounded("complete", ([journey, reached]) => journey === invocation && reached === exit);
  },
  discard: (world, [journey, edge, , cause], grounded) => {
    const parent = world.before.journeys.get(journey);
    const source = invokedOrigin(world, cause)?.source;
    return parent !== undefined && source !== undefined && pendingAt(world.model, world.before, parent).some((pending) => pending.edge === edge)
      && encloses(world.before, parent.vertexOccurrence, source) && grounded("cancel", ([invocation]) => invocation === cause);
  },
  selectVertex: (world, [journey, vertex, entry]) => entry === unchanged
    ? journey === world.selection.source && localTarget(world) === vertex && world.model.vertices.get(vertex)?.kind !== "exit"
    : sibling(world)?.id === journey && offered(world)?.toEntry === entry && world.model.entries.get(entry)?.state === vertex,
  enterChild: (world, [journey, entry], _grounded, delta) =>
    has(delta, "selectVertex", ([selected]) => selected === journey) && world.model.transitions.get(world.selection.edge)?.toEntry === entry,
  enterRoot: (world, [entry, edge, origin], _grounded, delta) => edge === world.selection.edge && offered(world)?.toEntry === entry
    && (origin === none || (origin === world.source?.vertexOccurrence && has(delta, "suspend", ([suspended]) => suspended === origin)))
};

const ungroundedCategory: Readonly<Record<keyof typeof checks | "leave", ProblemCategory>> = {
  leave: "ungroundedDeparture", complete: "fabricatedCompletion", suspend: "ungroundedSuspension", resume: "spuriousReturn", cancel: "fabricatedCancellation",
  return: "spuriousReturn", discard: "ungroundedDiscard", selectVertex: "ungroundedEntry", enterChild: "ungroundedEntry", enterRoot: "ungroundedEntry"
};

const factKey = (kind: DeltaKind, fact: Tuple) => `${kind}\u0000${fact.join("\u0000")}`;

/** Least fixpoint of grounded facts: a fact is grounded once its declared relation holds and its cause is grounded. */
function grounding(world: World, delta: SemanticDelta): ReadonlySet<string> {
  const grounded = new Set<string>();
  const isGrounded: Grounded = (kind, test) => delta[kind].some((fact) => grounded.has(factKey(kind, fact)) && test(fact));
  const checked = (Object.keys(ungroundedCategory) as (keyof typeof ungroundedCategory)[]).flatMap((kind) => delta[kind].map((fact) => [kind, fact] as const));
  for (let changed = true; changed; ) {
    changed = false;
    for (const [kind, fact] of checked) {
      if (grounded.has(factKey(kind, fact))) continue;
      const check = kind === "leave" ? leaveChecks[fact[1] as Via] : checks[kind];
      if (check?.(world, fact, isGrounded, delta)) changed = grounded.add(factKey(kind, fact)).size > 0;
    }
  }
  return grounded;
}

function selectionProblems(world: World): Problem[] {
  const { source, selection, before } = world;
  const fact = [selection.edge, selection.source];
  if (!source) return [{ category: "undeclaredMovement", kind: "selection", fact }];
  const suspended = [...before.journeys.values()].some((item) => item.invokedFrom?.source === source.vertexOccurrence);
  const declared = localTarget(world) !== undefined || offered(world) !== undefined;
  return [
    ...(suspended ? [{ category: "suspendedOrigin", kind: "selection", fact } as const] : []),
    ...(declared ? [] : [{ category: "undeclaredMovement", kind: "selection", fact } as const])
  ];
}

/**
 * The revised D10 outcome of an invocation (tmp/stage9a.md §7): preserved with neither side left; completed with a
 * return, the invoked Journey left and the source retained; or cancelled with both sides left and no return.
 */
function decided(delta: SemanticDelta, left: ReadonlySet<OccurrenceId>, invoked: JourneyOccurrence): boolean {
  const cancelled = has(delta, "cancel", ([id]) => id === invoked.id);
  const returned = has(delta, "return", ([id]) => id === invoked.id);
  const sourceLeft = left.has(invoked.invokedFrom!.source);
  return cancelled || returned ? cancelled !== returned && left.has(invoked.id) && sourceLeft === cancelled : !left.has(invoked.id) && !sourceLeft;
}

function integrityProblems(world: World, delta: SemanticDelta): Problem[] {
  const { before } = world;
  const left = new Set(delta.leave.map(([occurrence]) => occurrence));
  const problems: Problem[] = [];
  for (const [occurrence] of delta.retain) if (left.has(occurrence)) problems.push({ category: "leftAndRetained", kind: "retain", fact: [occurrence] });
  for (const occurrence of left) {
    const kept = insideOf(before, occurrence).filter((inner) => !left.has(inner));
    if (kept.length) problems.push({ category: "incompleteDeparture", kind: "leave", fact: [occurrence, ...kept] });
  }
  for (const journey of before.journeys.values()) {
    if (left.has(journey.vertexOccurrence) && !left.has(journey.id) && !reEntered(delta, world, journey.id)) {
      problems.push({ category: "orphanedOccurrence", kind: "leave", fact: [journey.id] });
    }
    if (journey.invokedFrom && !decided(delta, left, journey)) problems.push({ category: "invocationBreach", kind: "cancel", fact: [journey.id] });
  }
  return problems;
}

/** Every consequence checked against the before-configuration and the declared Graph: selection, grounding, integrity. */
export function validate(model: UjgModel, before: Configuration, selection: Selection, delta: SemanticDelta): readonly Problem[] {
  const world = worldOf(model, before, selection);
  const grounded = grounding(world, delta);
  const ungrounded = (Object.keys(ungroundedCategory) as (keyof typeof ungroundedCategory)[]).flatMap((kind) => delta[kind]
    .filter((fact) => !grounded.has(factKey(kind, fact)))
    .map((fact): Problem => ({ category: ungroundedCategory[kind], kind, fact })));
  return [...selectionProblems(world), ...ungrounded, ...integrityProblems(world, delta)];
}

// ---------------------------------------------------------------------------------------------------------------
// Materialization, footprint, evidence, observation.

const occurrenceOrder = (id: OccurrenceId) => Number(id.slice(1));
const byOccurrence = (left: Tuple, right: Tuple) => occurrenceOrder(left[0]) - occurrenceOrder(right[0]);

function vertexChange(model: UjgModel, delta: SemanticDelta, [journey, vertex, entry]: Tuple): VertexChange {
  const children = delta.enterChild.filter(([selected]) => selected === journey).map(([, child]) => [model.entries.get(child)!.journey, child] as const);
  return { vertex, ...(entry === unchanged ? {} : { entry }), ...(children.length ? { selection: new Map(children) } : {}) };
}

function assertIntact(before: Configuration, after: Configuration, left: ReadonlySet<OccurrenceId>): void {
  const vertices = new Set([...after.journeys.values()].map((item) => item.vertexOccurrence));
  for (const id of before.journeys.keys()) if (!left.has(id) && !after.journeys.has(id)) throw new Error(`materialization lost ${id}`);
  for (const item of after.journeys.values()) {
    if (item.parentScope !== undefined && !after.composites.has(item.parentScope)) throw new Error(`${item.id} has a dangling parent scope`);
    if (item.invokedFrom && !vertices.has(item.invokedFrom.source)) throw new Error(`${item.id} has a dangling invocation origin`);
  }
  for (const scope of after.composites.values()) if (scope.children.some((id) => !after.journeys.has(id))) throw new Error(`${scope.id} has a dangling child`);
}

/** Applies a validated delta atomically: removals, then vertex selections, completions and root entries on the existing allocator. */
export function materialize(model: UjgModel, before: Configuration, delta: SemanticDelta): Configuration {
  const left = new Set(delta.leave.map(([occurrence]) => occurrence));
  let after: Configuration = {
    ...before,
    journeys: new Map([...before.journeys].filter(([id]) => !left.has(id))),
    composites: new Map([...before.composites].filter(([id]) => !left.has(id)))
  };
  for (const fact of [...delta.selectVertex].sort(byOccurrence)) {
    const change = vertexChange(model, delta, fact);
    after = left.has(journeyOccurrence(before, fact[0]).vertexOccurrence) ? replaceVertex(model, after, fact[0], change) : selectVertex(model, after, fact[0], change);
  }
  for (const [journey, exit] of [...delta.complete].sort(byOccurrence)) if (!left.has(journey)) after = exitJourney(after, journey, exit);
  for (const [entry, edge, origin] of delta.enterRoot) {
    const { configuration, occurrence } = activateRoot(model, after, entry);
    after = origin === none ? configuration : withJourney(configuration, { ...journeyOccurrence(configuration, occurrence), invokedFrom: Object.freeze({ edge, source: origin }) });
  }
  assertIntact(before, after, left);
  return after;
}

/** Writes from delta facts; reads and scheduled exit-continuation writes as the explicit dependencies they are. */
export const footprintOf = (delta: SemanticDelta): Footprint => ({
  reads: new Set(delta.reads.map(([journey]) => journey)),
  writes: new Set([...delta.writes, ...delta.schedules].map(([journey]) => journey))
});

export type Evidence = Readonly<{ removed: readonly OccurrenceId[]; entered: readonly OccurrenceId[]; retained: readonly OccurrenceId[]; invocationReturn?: InvocationReturn }>;

/** Removed, entered and retained Journey occurrences and return evidence, read from the delta; only fresh identities come from `after`. */
export function evidenceOf(before: Configuration, after: Configuration, delta: SemanticDelta): Evidence {
  const left = new Set(delta.leave.map(([occurrence]) => occurrence));
  const completed = new Set(delta.complete.map(([journey]) => journey));
  const kept = [...before.journeys.values()].filter((item) => !left.has(item.id));
  const returned = delta.return[0];
  return {
    removed: [...before.journeys.keys()].filter((id) => left.has(id)),
    entered: [...kept.filter((item) => left.has(item.vertexOccurrence) || completed.has(item.id)).map((item) => item.id), ...[...after.journeys.keys()].filter((id) => !before.journeys.has(id))],
    retained: kept.filter((item) => !left.has(item.vertexOccurrence) && !completed.has(item.id)).map((item) => item.id),
    ...(returned ? { invocationReturn: { edge: returned[1], source: returned[2], exit: returned[3] } } : {})
  };
}

/** Observable leaves with suspension read from the invocation relation, not from rule constraints. */
export const observableLeaves = (configuration: Configuration) =>
  currentLeaves(configuration, new Set([...configuration.journeys.values()].flatMap((item) => (item.invokedFrom ? [item.invokedFrom.source] : []))));

// ---------------------------------------------------------------------------------------------------------------
// Support and denial from verdicts, with the kernel's precedence: prohibition, scope constraint, support, required.

export type Support = Readonly<{ category: RestrictionCategory; occurrences: readonly OccurrenceId[]; edges: readonly Id[] }>;
export type Denial =
  | Readonly<{ kind: "not-offered"; category: string }>
  | Readonly<{ kind: "constraint"; scope: OccurrenceId }>
  | Readonly<{ kind: "unsupported"; support: Support }>
  | Readonly<{ kind: "required"; candidate: Selection }>;

const named = (values: readonly string[]) => [...new Set(values.filter((value) => value !== none))].sort();

/** The first restriction in priority order, naming the occurrences and edges of its first instance. */
export function supportOf(verdicts: Verdicts): Support | undefined {
  for (const category of restrictionCategories) {
    const [first] = verdicts.unsupported.filter(([name]) => name === category).sort((left, right) => left.join(" ").localeCompare(right.join(" ")));
    if (first) return { category, occurrences: named([first[1], first[2]]), edges: named([first[3], first[4]]) };
  }
  return undefined;
}

/** The denial a selection's verdicts amount to; `offered` is the input order that names a required continuation. */
export function denialOf(verdicts: Verdicts, candidate: Selection, offered: readonly Selection[]): Denial | undefined {
  const [prohibited] = verdicts.prohibited;
  if (prohibited) return { kind: "not-offered", category: prohibited[0] };
  const [scope] = verdicts.deferred.map(([invocation]) => invocation).sort((left, right) => occurrenceOrder(left) - occurrenceOrder(right));
  if (scope !== undefined) return { kind: "constraint", scope };
  const support = supportOf(verdicts);
  if (support) return { kind: "unsupported", support };
  const required = (item: Selection) => verdicts.pendingRequired.some(([journey, edge, child]) => journey === item.source && edge === item.edge && child === item.child);
  const first = offered.find(required);
  return first && !required(candidate) ? { kind: "required", candidate: first } : undefined;
}

/**
 * A derivation's outcome for one selection: a denial, or validation problems, or violations the front-end derives
 * itself, or else the materialized after-configuration with its evidence.
 */
export type Outcome = Readonly<{
  derivation: Derivation; footprint: Footprint; support?: Support; denial?: Denial; problems: readonly Problem[]; after?: Configuration; evidence?: Evidence;
}>;

export function outcome(front: FrontEnd, model: UjgModel, before: Configuration, candidate: Selection, offered: readonly Selection[] = [candidate]): Outcome {
  const selection = selectionOf(candidate);
  const derivation = front.derive(model, before, selection);
  const support = supportOf(derivation.verdicts);
  const denial = denialOf(derivation.verdicts, candidate, offered);
  const problems = validate(model, before, selection, derivation.delta);
  const base = { derivation, footprint: footprintOf(derivation.delta), ...(support ? { support } : {}), ...(denial ? { denial } : {}), problems };
  if (denial || problems.length || derivation.verdicts.violation.length) return base;
  const after = materialize(model, before, derivation.delta);
  return { ...base, after, evidence: evidenceOf(before, after, derivation.delta) };
}
