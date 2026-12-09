import { without } from "../delta.js";

// Graph lifecycle semantics as rules over the projected relations. Construct rules state direct movement intent only;
// shared rules derive containment departure, completion, cancellation and its propagation, continuation discard,
// integrity and footprints without naming a transition class. Spec lines cite specs/ed/graph/index.md at 2a54cc5.

/** Derived relations over the occurrence configuration. */
export const relationRules = {
  "relation.inside-scope": "inside(X, Y) :- parentScope(X, Y)",
  "relation.inside-journey": "inside(V, J) :- at(J, _, V)",
  "relation.within": "within(X, Y) :- inside(X, Y)",
  "relation.within-nested": "within(X, Y) :- inside(X, Z), within(Z, Y)",
  "relation.invoked": "invoked(I) :- invokedFrom(I, _, _)",
  "relation.exit-vertex": "exitVertex(V) :- vertexKind(V, exit)"
};

/** Direct movement intent, one group per Graph construct. */
export const constructRules = {
  // Transition (spec 219), including own-JourneyExit completion and parent exit continuations (spec 109).
  "transition.move": "moveTo(J, To, E) :- selected(E, J), journeyOcc(J, Jy), at(J, From, _), localTransition(Jy, E, From, To)",
  // AdjacentTransition (spec 235): either crossing leaves one vertex and enters the other.
  "adjacent.forward": "moveTo(J, To, E) :- selected(E, J), crossing(forward), journeyOcc(J, Jy), at(J, From, _), adjacentTransition(Jy, E, From, To)",
  "adjacent.backward": "moveTo(J, From, E) :- selected(E, J), crossing(backward), journeyOcc(J, Jy), at(J, To, _), adjacentTransition(Jy, E, From, To)",
  // StateCollection member transition (spec 137): leaves the current member and enters another.
  "member.move": "moveTo(J, St, E) :- selected(E, J), at(J, St, _), memberTransition(St, E)",
  // CompositionTransition (spec 397-405): the source, both children and their CompositeState are retained.
  "composition.sibling": "sibling(T, Entry, E) :- selected(E, S), at(S, St, _), offers(St, E), entryTransition(E, composition), toEntry(E, Entry), journeyEntry(Entry, Jy, _), parentScope(S, C), parentScope(T, C), journeyOcc(T, Jy), neq(S, T)",
  "composition.select": "selectVertex(T, V, Entry) :- sibling(T, Entry, _), journeyEntry(Entry, _, V)",
  "composition.replace": "leave(W, toEntry, E) :- sibling(T, Entry, E), journeyEntry(Entry, _, V), at(T, Current, W), neq(Current, V)",
  "composition.keep": "retain(W) :- sibling(T, Entry, _), journeyEntry(Entry, _, V), at(T, V, W)",
  "composition.retain-source": "retain(X) :- sibling(_, _, E), selected(E, S), at(S, _, X)",
  "composition.retain-source-journey": "retain(S) :- sibling(_, _, E), selected(E, S)",
  "composition.retain-target": "retain(T) :- sibling(T, _, _)",
  "composition.retain-scope": "retain(C) :- sibling(T, _, _), parentScope(T, C)",
  "composition.reads": "reads(T) :- sibling(T, _, _)",
  // InvokingTransition (spec 329, 339): the source is retained and suspended; the destination enters with an origin.
  "invoking.suspend": "suspend(V, from, E) :- selected(E, J), at(J, St, V), offers(St, E), entryTransition(E, invoking)",
  "invoking.retain": "retain(V) :- suspend(V, from, _)",
  "invoking.enter": "enterRoot(Entry, E, V) :- suspend(V, from, E), toEntry(E, Entry)",
  // OutgoingTransition (spec 311): leaves the source occurrence and enters the destination; no return.
  "outgoing.leave": "leave(V, from, E) :- selected(E, J), at(J, St, V), offers(St, E), entryTransition(E, outgoing)",
  "outgoing.enter": "enterRoot(Entry, E, none) :- selected(E, J), at(J, St, _), offers(St, E), entryTransition(E, outgoing), toEntry(E, Entry)"
};

/** Shared lifecycle closure: no rule here names a transition class or a construct predicate. */
export const sharedRules = {
  // Local movement (spec 219, 235): leave the source vertex; an exit completes, any other vertex is selected.
  "local.leave": "leave(V, from, E) :- moveTo(J, _, E), at(J, _, V)",
  "local.complete": "complete(J, X, to, E) :- moveTo(J, X, E), exitVertex(X)",
  "local.select": "selectVertex(J, V, unchanged) :- moveTo(J, V, _), not exitVertex(V)",
  "local.child": "enterChild(J, Entry) :- moveTo(J, V, E), toEntry(E, Entry), not exitVertex(V)",
  // Structural departure closure (spec 111): what a left occurrence contains is left; a Journey left without a vertex is left.
  // Neither re-leaves the occurrence whose departure caused the one it follows from.
  "departure.contained": "leave(X, contained, Y) :- leave(Y, _, Cause), inside(X, Y), neq(Cause, X)",
  "departure.kept-select": "kept(J) :- selectVertex(J, _, _)",
  "departure.kept-complete": "kept(J) :- complete(J, _, _, _), not invoked(J)",
  "departure.orphaned": "leave(J, orphaned, V) :- leave(V, _, Cause), at(J, _, V), neq(Cause, J), not kept(J)",
  // Binding departure policy (Stage 9 whole-root subset): a left child Journey occurrence leaves its CompositeState occurrence.
  "policy.enclosing": "leave(C, enclosing, J) :- leave(J, _, Cause), parentScope(J, C), neq(Cause, C)",
  // Invocation completion (spec 349): a declared local Transition of the invoked Journey into one of its own exits.
  "completion.completed": "completed(I, X) :- complete(I, X, _, E), invoked(I), selected(E, I), journeyOcc(I, Jy), at(I, From, _), exitTransition(Jy, E, From, X)",
  "completion.any": "completedAny(I) :- completed(I, _)",
  "completion.return": "return(I, E0, V, X) :- completed(I, X), invokedFrom(I, E0, V)",
  "completion.resume": "resume(V, returned, I) :- return(I, _, V, _)",
  "completion.retain": "retain(V) :- resume(V, _, _)",
  // Cancellation (spec 359-371): leaving either side before completion cancels and leaves the other side, which propagates.
  "cancellation.departed": "cancel(I, departed, I) :- invoked(I), leave(I, Via, _), neq(Via, cancelled), not completedAny(I)",
  "cancellation.source": "cancel(I, sourceDeparted, V) :- invokedFrom(I, _, V), leave(V, Via, _), neq(Via, cancelled)",
  "cancellation.leaves-source": "leave(V, cancelled, I) :- cancel(I, departed, _), invokedFrom(I, _, V)",
  "cancellation.leaves-invoked": "leave(I, cancelled, I) :- cancel(I, sourceDeparted, _)",
  // Exit-continuation discard (spec 345): a continuation deferred by a retained scope is discarded with its invocation.
  "discard.pending": "pending(P, E, K) :- exited(K), at(K, X, _), parentScope(K, C), at(P, Composite, C), journeyOcc(P, Pj), exitContinuation(Pj, E, Composite, X, _)",
  "discard.retained-scope": "retainedScope(C, I) :- invokedFrom(I, _, V), within(V, C)",
  "discard.discard": "discard(P, E, cancelled, I) :- pending(P, E, _), at(P, _, C), retainedScope(C, I), cancel(I, _, _)",
  // Integrity.
  "integrity.left-and-retained": "violation(leftAndRetained, O) :- leave(O, _, _), retain(O)",
  "integrity.return-and-cancel": "violation(spuriousReturn, I) :- return(I, _, _, _), cancel(I, _, _)",
  "integrity.fabricated-completion": "violation(fabricatedCompletion, J) :- complete(J, _, _, _), invoked(J), not completedAny(J)",
  "integrity.suspended-origin": "prohibited(suspendedOrigin, V) :- selected(_, J), at(J, _, V), invokedFrom(_, _, V)",
  // Footprint: writes from delta facts; reads and scheduled exit continuations as explicit dependencies.
  "footprint.reads": "reads(J) :- selected(_, J)",
  "footprint.left": "writes(J) :- leave(J, _, _), journeyOcc(J, _)",
  "footprint.selected": "writes(J) :- selectVertex(J, _, _)",
  "footprint.completed": "writes(J) :- complete(J, _, _, _)",
  "footprint.suspended": "writes(J) :- suspend(V, _, _), at(J, _, V)",
  "footprint.reaches": "reaches(J, X) :- complete(J, X, _, _)",
  "footprint.continues": "continues(P, To) :- reaches(J, X), parentScope(J, C), at(P, Composite, C), journeyOcc(P, Pj), exitContinuation(Pj, _, Composite, X, To)",
  "footprint.reaches-on": "reaches(P, X) :- continues(P, X), exitVertex(X)",
  "footprint.scheduled": "schedules(K) :- continues(P, _), within(K, P), journeyOcc(K, _)",
  "footprint.scheduled-parent": "schedules(P) :- continues(P, _)"
};

/** The binding's invocation scope (D10): movements outside an active invocation are deferred, and so are its continuations. */
export const scopeRules = {
  "scope.lineage": "lineage(J, J) :- journeyOcc(J, _)",
  "scope.lineage-scope": "lineage(J, A) :- parentScope(J, C), at(P, _, C), lineage(P, A)",
  "scope.lineage-invocation": "lineage(J, A) :- invokedFrom(J, _, V), at(S, _, V), lineage(S, A)",
  "scope.deferred": "deferred(I) :- selected(_, J), invoked(I), not lineage(J, I)",
  "scope.outside": "outsideInvocation(P) :- invoked(I), journeyOcc(P, _), not lineage(P, I)",
  "scope.required": "pendingRequired(P, E, K) :- pending(P, E, K), not outsideInvocation(P)"
};

/** The Stage 9 supported subset: construct restrictions first, then construct-neutral lifecycle restrictions. */
export const restrictionRules = {
  "restriction.commandless-transition": "unsupported(commandless, none, none, none, none) :- selected(E, _), localTransition(_, E, _, _), not fromExit(E, _), not command(E, _)",
  "restriction.command-continuation": "unsupported(commandContinuation, none, none, none, none) :- selected(E, _), fromExit(E, _), command(E, _)",
  "restriction.source-state": "sourceState(St) :- selected(_, J), at(J, St, _), vertexKind(St, state)",
  "restriction.nested-source-state": "sourceState(St) :- selected(_, J), at(J, _, C), within(K, C), journeyOcc(K, _), not exited(K), at(K, St, _), vertexKind(St, state)",
  "restriction.materialized-any": "materializedCrossing(E, D) :- materialization(E, D, none)",
  "restriction.materialized-source": "materializedCrossing(E, D) :- materialization(E, D, St), sourceState(St)",
  "restriction.no-materialization": "unsupported(noMaterialization, none, none, E, none) :- selected(E, _), crossing(D), not materializedCrossing(E, D)",
  "restriction.state-collection": "unsupported(stateCollection, none, none, none, none) :- selected(E, J), at(J, St, _), memberTransition(St, E)",
  "restriction.has-sibling": "hasSibling(E) :- sibling(_, _, E)",
  "restriction.not-sibling": "unsupported(notSibling, none, none, none, none) :- selected(E, _), entryTransition(E, composition), not hasSibling(E)",
  "restriction.inactive-sibling": "unsupported(inactiveSibling, none, none, none, none) :- sibling(T, _, _), exited(T)",
  "restriction.commandless-composition": "unsupported(commandless, none, none, none, none) :- selected(E, _), entryTransition(E, composition), not command(E, _)",
  "restriction.entry-selector": "unsupported(entrySelector, J, none, E, none) :- selected(E, J), entryTransition(E, K), neq(K, composition), not toEntry(E, _)",
  "restriction.guarded-invocation": "unsupported(guardedInvocation, none, none, none, none) :- selected(E, _), entryTransition(E, invoking), condition(E, _)",
  "restriction.invocation-effect": "unsupported(invocationEffect, J, none, E, none) :- selected(E, J), entryTransition(E, invoking), effect(E, _)",
  "restriction.commandless-entry": "unsupported(commandless, J, none, E, none) :- selected(E, J), entryTransition(E, K), neq(K, composition), not command(E, _)",
  "restriction.nested-invocation": "unsupported(nestedInvocation, J, A, E, E0) :- suspend(V, _, E), at(J, _, V), lineage(J, A), invokedFrom(A, E0, _)",
  "restriction.cancels-invocation": "unsupported(cancelsInvocation, J, I, E, E0) :- selected(E, J), cancel(I, departed, _), invokedFrom(I, E0, _)",
  "restriction.departed-root": "departedRoot(O) :- leave(O, _, _), journeyOcc(O, _), not parentScope(O, _)",
  "restriction.occupied-destination": "unsupported(occupiedDestination, J, O, E, none) :- selected(E, J), enterRoot(Entry, E, none), journeyEntry(Entry, Jy, _), journeyOcc(O, Jy), not departedRoot(O)",
  "restriction.invoked-side": "invokedSideCancel(I) :- cancel(I, departed, _)",
  "restriction.writes-suspended-source": "unsupported(writesSuspendedSource, Jv, I, none, E0) :- writes(Jv), at(Jv, _, V), invokedFrom(I, E0, V), not invokedSideCancel(I)"
};

export type RuleSet = Readonly<Record<string, string>>;

export const stage9Rules: RuleSet = { ...relationRules, ...constructRules, ...sharedRules, ...scopeRules, ...restrictionRules };
/** Stage 9a supports cancellation started inside the invoked Journey: the Stage 9 subset without that one restriction. */
export const stage9aRules: RuleSet = without(stage9Rules, "restriction.cancels-invocation" satisfies keyof typeof restrictionRules);
