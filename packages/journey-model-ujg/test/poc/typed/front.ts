// The typed front-end: the declarative design as plain functions over the typed model and configuration. Construct
// producers state direct movement intent; shared closure steps derive departure, completion, cancellation and its
// propagation, discard, integrity and footprints to a fixpoint without naming a transition class; verdict steps read
// the closed delta once. Stratification is the step order: a closure step reads negatively only what `local` and
// `completion` fix in their first run.
import { exitContinuations } from "../../../src/semantics/candidates.js";
import { ancestry, nestedIn, type InvocationOrigin, type JourneyOccurrence, type OccurrenceId } from "../../../src/semantics/configuration.js";
import { subtree } from "../../../src/semantics/footprint.js";
import {
  declaredExit, deltaVocabulary, encloses, factsOf, insideOf, intentVocabulary, localTarget, none, offered, pendingAt, reEntered, sibling, unchanged, verdictVocabulary, without, worldOf,
  type DeltaKind, type FrontEnd, type SemanticDelta, type Tuple, type VerdictKind, type World
} from "../delta.js";

type Kind = DeltaKind | VerdictKind | keyof typeof intentVocabulary;
export type Intent = Partial<Record<Kind, readonly Tuple[]>>;

/** A deduplicating fact store; `changed` records whether a closure round added anything. */
export class Facts {
  private readonly keys = new Set<string>();
  private readonly tuples = new Map<Kind, Tuple[]>();
  changed = false;
  add(kind: Kind, ...tuple: string[]): void {
    const key = `${kind}\u0000${tuple.join("\u0000")}`;
    if (this.keys.has(key)) return;
    this.keys.add(key);
    this.tuples.set(kind, [...this.of(kind), tuple]);
    this.changed = true;
  }
  addAll(intent: Intent): void {
    for (const [kind, tuples] of Object.entries(intent) as [Kind, readonly Tuple[]][]) for (const tuple of tuples) this.add(kind, ...tuple);
  }
  of(kind: Kind): readonly Tuple[] { return this.tuples.get(kind) ?? []; }
  has(kind: Kind, test: (fact: Tuple) => boolean): boolean { return this.of(kind).some(test); }
  get size(): number { return this.keys.size; }
  get delta(): SemanticDelta { return factsOf(deltaVocabulary, (kind) => this.of(kind)); }
}

export type Producer = (world: World) => Intent;
export type Step = (world: World, facts: Facts) => void;

const journeyAt = (world: World, vertexOccurrence: OccurrenceId) => [...world.before.journeys.values()].find((item) => item.vertexOccurrence === vertexOccurrence);
type Invoked = JourneyOccurrence & Readonly<{ invokedFrom: InvocationOrigin }>;
const invocations = (world: World) => [...world.before.journeys.values()].filter((item): item is Invoked => item.invokedFrom !== undefined);
/** A `complete` fact the selected movement grounds: a declared local Transition of an invoked Journey into its own exit (spec 349). */
const completes = ({ model, before, selection }: World, [journey, exit, , cause]: Tuple) => {
  const occurrence = before.journeys.get(journey);
  return !!occurrence?.invokedFrom && journey === selection.source && cause === selection.edge && declaredExit(model, occurrence, selection.edge, exit);
};
/** Completion read from the relation, never from `return` facts, which direct intent could fabricate. */
const completed = (world: World, facts: Facts, invocation: OccurrenceId) => facts.has("complete", (fact) => fact[0] === invocation && completes(world, fact));

// ---------------------------------------------------------------------------------------------------------------
// Direct movement intent, one producer per Graph construct.

function composition(world: World): Intent {
  const target = sibling(world);
  if (!target) return {};
  const { edge } = world.selection;
  const entry = offered(world)!.toEntry!;
  const vertex = world.model.entries.get(entry)!.state;
  const origin = world.source!;
  const replaced = target.vertex !== vertex;
  return {
    selectVertex: [[target.id, vertex, entry]],
    leave: replaced ? [[target.vertexOccurrence, "toEntry", edge]] : [],
    retain: [...(replaced ? [] : [[target.vertexOccurrence]]), [origin.vertexOccurrence], [origin.id], [target.id], [target.parentScope!]],
    reads: [[target.id]]
  };
}

export const constructs = {
  // Transition, AdjacentTransition and StateCollection member movement (spec 219, 235, 137): within the source Journey.
  local: (world) => {
    const target = localTarget(world);
    return target === undefined ? {} : { moveTo: [[world.selection.source, target, world.selection.edge]] };
  },
  // CompositionTransition (spec 397-405).
  composition,
  // InvokingTransition (spec 329, 339): the source is retained and suspended; the destination enters with an origin.
  invoking: (world) => {
    const edge = offered(world);
    if (edge?.kind !== "invoking") return {};
    const vertex = world.source!.vertexOccurrence;
    return { suspend: [[vertex, "from", edge.id]], retain: [[vertex]], enterRoot: edge.toEntry ? [[edge.toEntry, edge.id, vertex]] : [] };
  },
  // OutgoingTransition (spec 311): leaves the source occurrence and enters the destination; no return.
  outgoing: (world) => {
    const edge = offered(world);
    if (edge?.kind !== "outgoing") return {};
    return { leave: [[world.source!.vertexOccurrence, "from", edge.id]], enterRoot: edge.toEntry ? [[edge.toEntry, edge.id, none]] : [] };
  }
} satisfies Record<string, Producer>;

// ---------------------------------------------------------------------------------------------------------------
// Shared lifecycle closure: no step names a transition class.

/** Journey occurrences whose exit continuations a completion schedules, with their subtrees (the kernel's `withExitContinuations`). */
function scheduled(world: World, facts: Facts): void {
  const { model, before } = world;
  const queue = facts.of("complete").map(([journey, exit]) => [before.journeys.get(journey)!, exit] as const);
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [journey, exit] = next;
    const parent = journey.parentScope === undefined ? undefined : journeyAt(world, journey.parentScope);
    for (const edge of parent ? exitContinuations(model, parent.journey, parent.vertex, exit) : []) {
      for (const id of subtree(before, parent!)) facts.add("schedules", id);
      if (model.vertices.get(edge.to)?.kind === "exit") queue.push([parent!, edge.to]);
    }
  }
}

export const closure = {
  // Local movement (spec 219, 235): leave the source vertex; an exit completes, any other vertex is selected.
  local: ({ model, before }, facts) => {
    for (const [journey, vertex, edge] of facts.of("moveTo")) {
      facts.add("leave", before.journeys.get(journey)!.vertexOccurrence, "from", edge);
      if (model.vertices.get(vertex)?.kind === "exit") { facts.add("complete", journey, vertex, "to", edge); continue; }
      facts.add("selectVertex", journey, vertex, unchanged);
      const entry = model.transitions.get(edge)?.toEntry;
      if (entry) facts.add("enterChild", journey, entry);
    }
  },
  // Invocation completion (spec 349): a declared local Transition of the invoked Journey into one of its own exits.
  completion: (world, facts) => {
    for (const fact of facts.of("complete").filter((item) => completes(world, item))) {
      const [journey, exit] = fact;
      const { edge, source } = world.before.journeys.get(journey)!.invokedFrom!;
      facts.add("return", journey, edge, source, exit);
      facts.add("resume", source, "returned", journey);
      facts.add("retain", source);
    }
  },
  // Structural departure closure (spec 111); neither step re-leaves the occurrence whose departure caused its cause.
  "departure.contained": ({ before }, facts) => {
    for (const [left, , cause] of facts.of("leave")) for (const inner of insideOf(before, left)) if (inner !== cause) facts.add("leave", inner, "contained", left);
  },
  "departure.orphaned": (world, facts) => {
    const delta = facts.delta;
    for (const [left, , cause] of facts.of("leave")) {
      const journey = journeyAt(world, left);
      if (journey && journey.id !== cause && !reEntered(delta, world, journey.id)) facts.add("leave", journey.id, "orphaned", left);
    }
  },
  // Binding departure policy (Stage 9 whole-root subset): a left child Journey occurrence leaves its CompositeState occurrence.
  "policy.enclosing": ({ before }, facts) => {
    for (const [left, , cause] of facts.of("leave")) {
      const scope = before.journeys.get(left)?.parentScope;
      if (scope !== undefined && scope !== cause) facts.add("leave", scope, "enclosing", left);
    }
  },
  // Cancellation (spec 359-371): leaving either side before completion cancels and leaves the other side, which propagates.
  "cancellation.departed": (world, facts) => {
    for (const invoked of invocations(world)) {
      const left = facts.has("leave", ([id, through]) => id === invoked.id && through !== "cancelled");
      if (left && !completed(world, facts, invoked.id)) facts.add("cancel", invoked.id, "departed", invoked.id);
    }
  },
  "cancellation.source": (world, facts) => {
    for (const invoked of invocations(world)) {
      const { source } = invoked.invokedFrom;
      if (facts.has("leave", ([id, through]) => id === source && through !== "cancelled")) facts.add("cancel", invoked.id, "sourceDeparted", source);
    }
  },
  "cancellation.leaves": ({ before }, facts) => {
    for (const [invocation, step] of facts.of("cancel")) {
      facts.add("leave", step === "departed" ? before.journeys.get(invocation)!.invokedFrom!.source : invocation, "cancelled", invocation);
    }
  },
  // Exit-continuation discard (spec 345): a continuation deferred by a retained scope is discarded with its invocation.
  discard: (world, facts) => {
    for (const [invocation] of facts.of("cancel")) {
      const source = world.before.journeys.get(invocation)!.invokedFrom!.source;
      for (const parent of world.before.journeys.values()) {
        if (!encloses(world.before, parent.vertexOccurrence, source)) continue;
        for (const { edge } of pendingAt(world.model, world.before, parent)) facts.add("discard", parent.id, edge, "cancelled", invocation);
      }
    }
  },
  integrity: (world, facts) => {
    for (const [occurrence] of facts.of("retain")) if (facts.has("leave", ([left]) => left === occurrence)) facts.add("violation", "leftAndRetained", occurrence);
    for (const [invocation] of facts.of("return")) if (facts.has("cancel", ([id]) => id === invocation)) facts.add("violation", "spuriousReturn", invocation);
    for (const [journey] of facts.of("complete")) {
      if (world.before.journeys.get(journey)?.invokedFrom && !completed(world, facts, journey)) facts.add("violation", "fabricatedCompletion", journey);
    }
    const origin = world.source?.vertexOccurrence;
    if (origin && invocations(world).some((item) => item.invokedFrom.source === origin)) facts.add("prohibited", "suspendedOrigin", origin);
  },
  // Footprint: writes from delta facts; reads and scheduled exit continuations as explicit dependencies.
  footprint: (world, facts) => {
    facts.add("reads", world.selection.source);
    const written = [
      ...facts.of("leave").filter(([left]) => world.before.journeys.has(left)), ...facts.of("selectVertex"), ...facts.of("complete"),
      ...facts.of("suspend").map(([vertex]) => [journeyAt(world, vertex)!.id])
    ];
    for (const [journey] of written) facts.add("writes", journey);
    scheduled(world, facts);
  }
} satisfies Record<string, Step>;

// ---------------------------------------------------------------------------------------------------------------
// Verdicts on the closed delta: the binding's invocation scope (D10), required continuations, the Stage 9 subset.

const lineage = (world: World, id: OccurrenceId) => new Set(ancestry(world.before, id).map((item) => item.id));
const unsupported = (facts: Facts, category: string, occurrence = none, other = none, edge = none, otherEdge = none) =>
  facts.add("unsupported", category, occurrence, other, edge, otherEdge);

/** States a nested-composite materialization can start from: the source's current State and active nested States. */
function sourceStates(world: World): ReadonlySet<string> {
  const { model, before, source } = world;
  const nested = nestedIn(before, source!.vertexOccurrence).journeys.map((id) => before.journeys.get(id)!).filter((item) => item.status === "active");
  return new Set([source!, ...nested].map((item) => item.vertex).filter((vertex) => model.vertices.get(vertex)?.kind === "state"));
}

function noMaterialization(world: World, facts: Facts): void {
  const { model, selection } = world;
  if (!selection.direction) return;
  const states = sourceStates(world);
  const declared = [...model.materializations.values()].some((item) => item.transition === selection.edge
    && item.direction?.slice("operability:".length) === selection.direction && (item.sourceState === undefined || states.has(item.sourceState)));
  if (!declared) unsupported(facts, "noMaterialization", none, none, selection.edge);
}

function entryRestrictions(world: World, facts: Facts): void {
  const edge = world.model.entryTransitions.get(world.selection.edge);
  if (!edge || edge.kind === "composition") return;
  const { source, edge: id } = world.selection;
  if (!edge.toEntry) unsupported(facts, "entrySelector", source, none, id);
  if (!edge.command) unsupported(facts, "commandless", source, none, id);
  if (edge.kind === "invoking" && edge.condition) unsupported(facts, "guardedInvocation");
  if (edge.kind === "invoking" && edge.effect) unsupported(facts, "invocationEffect", source, none, id);
}

function compositionRestrictions(world: World, facts: Facts): void {
  const edge = world.model.entryTransitions.get(world.selection.edge);
  if (edge?.kind !== "composition") return;
  const target = sibling(world);
  if (!target) unsupported(facts, "notSibling");
  if (target?.status === "exited") unsupported(facts, "inactiveSibling");
  if (!edge.command) unsupported(facts, "commandless");
}

function localRestrictions(world: World, facts: Facts): void {
  const edge = world.model.transitions.get(world.selection.edge);
  if (edge?.kind === "transition" && !edge.fromExit && !edge.command) unsupported(facts, "commandless");
  if (edge?.fromExit && edge.command) unsupported(facts, "commandContinuation");
  const member = [...world.model.stateCollections.values()].some((item) => item.member === world.source?.vertex && item.memberTransitions.includes(world.selection.edge));
  if (member) unsupported(facts, "stateCollection");
}

/** Construct-neutral lifecycle restrictions of the binding, each read from the closed delta. */
const lifecycle = {
  nestedInvocation: (world, facts) => {
    for (const [vertex, , edge] of facts.of("suspend")) {
      const journey = journeyAt(world, vertex)!;
      for (const ancestor of ancestry(world.before, journey.id)) if (ancestor.invokedFrom) unsupported(facts, "nestedInvocation", journey.id, ancestor.id, edge, ancestor.invokedFrom.edge);
    }
  },
  cancelsInvocation: ({ before, selection }, facts) => {
    for (const [invocation, step] of facts.of("cancel")) {
      if (step === "departed") unsupported(facts, "cancelsInvocation", selection.source, invocation, selection.edge, before.journeys.get(invocation)!.invokedFrom!.edge);
    }
  },
  occupiedDestination: ({ model, before, selection }, facts) => {
    const departedRoot = (item: JourneyOccurrence) => item.parentScope === undefined && facts.has("leave", ([id]) => id === item.id);
    for (const [entry, edge] of facts.of("enterRoot").filter(([, , origin]) => origin === none)) {
      const journey = model.entries.get(entry)!.journey;
      for (const item of before.journeys.values()) if (item.journey === journey && !departedRoot(item)) unsupported(facts, "occupiedDestination", selection.source, item.id, edge);
    }
  },
  writesSuspendedSource: (world, facts) => {
    const invokedSide = new Set(facts.of("cancel").filter(([, step]) => step === "departed").map(([invocation]) => invocation));
    for (const [written] of facts.of("writes")) {
      const vertex = world.before.journeys.get(written)!.vertexOccurrence;
      for (const invoked of invocations(world).filter((item) => item.invokedFrom.source === vertex && !invokedSide.has(item.id))) {
        unsupported(facts, "writesSuspendedSource", written, invoked.id, none, invoked.invokedFrom.edge);
      }
    }
  }
} satisfies Record<string, Step>;

export const verdicts = {
  scope: (world, facts) => {
    const within = lineage(world, world.selection.source);
    for (const invoked of invocations(world)) if (!within.has(invoked.id)) facts.add("deferred", invoked.id);
    for (const parent of world.before.journeys.values()) {
      if (!invocations(world).every((invoked) => lineage(world, parent.id).has(invoked.id))) continue;
      for (const { edge, child } of pendingAt(world.model, world.before, parent)) facts.add("pendingRequired", parent.id, edge, child);
    }
  },
  local: localRestrictions,
  materialization: noMaterialization,
  composition: compositionRestrictions,
  entry: entryRestrictions,
  ...lifecycle
} satisfies Record<string, Step>;

export type TypedRules = Readonly<{ constructs: Readonly<Record<string, Producer>>; closure: Readonly<Record<string, Step>>; verdicts: Readonly<Record<string, Step>> }>;
export const stage9: TypedRules = { constructs, closure, verdicts };
/** Stage 9a supports cancellation started inside the invoked Journey: the Stage 9 subset without that one restriction. */
export const stage9a: TypedRules = { ...stage9, verdicts: without(verdicts, "cancelsInvocation" satisfies keyof typeof verdicts) };

export function typed(rules: TypedRules = stage9): FrontEnd {
  return {
    name: "typed",
    derive(model, configuration, selection) {
      const world = worldOf(model, configuration, selection);
      const facts = new Facts();
      for (const produce of Object.values(rules.constructs)) facts.addAll(produce(world));
      let iterations = 0;
      do {
        facts.changed = false;
        iterations++;
        for (const step of Object.values(rules.closure)) step(world, facts);
      } while (facts.changed);
      for (const step of Object.values(rules.verdicts)) step(world, facts);
      return { delta: facts.delta, verdicts: factsOf(verdictVocabulary, (kind) => facts.of(kind)), iterations, facts: facts.size };
    }
  };
}
