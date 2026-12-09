// Kernel-style Stage 9a baseline: the minimal set of semantics/kernel.ts that Stage 9a touches, copied and extended in
// the current style without refactoring (tmp/stage9a.md §7–§8). `protectSuspended` exempts the precise supported
// departure, and the central D10 check accepts three outcomes. Stage 9a changes are marked "9a".
import { unsupported } from "../../../src/document.js";
import type { UjgModel } from "../../../src/model/model.js";
import { candidateKey, compareCandidates, type Candidate, type MoveRule, type ScopeConstraint } from "../../../src/semantics/candidates.js";
import { ancestry, withinScope, type Configuration, type JourneyOccurrence, type OccurrenceId } from "../../../src/semantics/configuration.js";
import { withExitContinuations, type Footprint } from "../../../src/semantics/footprint.js";
import type { MoveDenial } from "../../../src/semantics/kernel.js";
import { adjacencyRule } from "../../../src/semantics/rules/adjacency.js";
import { compositionRule } from "../../../src/semantics/rules/composition.js";
import { stateCollectionRule } from "../../../src/semantics/rules/discovery.js";
import { exitContinuationRule } from "../../../src/semantics/rules/exit-continuation.js";
import { invocationRule } from "../../../src/semantics/rules/invocation.js";
import { transitionRule } from "../../../src/semantics/rules/transition.js";
import { returnedInvocation } from "../../../src/semantics/walk.js";
import { departure, outgoingRule } from "./outgoing.js";

export const stage9aRules: readonly MoveRule[] = Object.freeze([
  transitionRule, exitContinuationRule, compositionRule, invocationRule, outgoingRule, adjacencyRule, stateCollectionRule
]);

type Evaluation = Readonly<{ offered: readonly Candidate[]; permitted: readonly Candidate[]; denials: ReadonlyMap<string, MoveDenial> }>;
type MoveCheck = Readonly<{ ok: true; candidate: Candidate }> | Readonly<{ ok: false; denial: MoveDenial }>;

const collectConstraints = (rules: readonly MoveRule[], configuration: Configuration): readonly ScopeConstraint[] =>
  rules.flatMap((rule) => rule.constraints?.(configuration) ?? []);

const suspendedMap = (constraints: readonly ScopeConstraint[]): ReadonlyMap<OccurrenceId, ScopeConstraint> =>
  new Map(constraints.flatMap((constraint) => constraint.suspended.map((vertex) => [vertex, constraint] as const)));

/** 9a: the invocation a supported OutgoingTransition departs from inside, which it cancels on purpose (§8). */
const cancelledBy = (configuration: Configuration, candidate: Candidate): OccurrenceId | undefined =>
  candidate.rule === outgoingRule.rule ? departure(configuration, candidate.source).invoked?.id : undefined;

function protectSuspended(
  model: UjgModel,
  configuration: Configuration,
  rule: MoveRule,
  candidate: Candidate,
  suspended: ReadonlyMap<OccurrenceId, ScopeConstraint>
): Candidate {
  if (!candidate.supported || !suspended.size) return candidate;
  const cancelled = cancelledBy(configuration, candidate);
  for (const id of rule.footprint(model, configuration, candidate).writes) {
    const vertex = configuration.journeys.get(id)?.vertexOccurrence;
    const blocker = vertex === undefined ? undefined : suspended.get(vertex);
    // 9a: leaving the suspended source of the invocation the departure cancels is intended.
    if (blocker && blocker.scope !== cancelled) return { ...candidate, supported: false, reason: `leaving suspended source ${id} while ${blocker.description} is active is not supported` };
  }
  return candidate;
}

const requiredDescription = (candidate: Candidate) => `the required exit continuation ${candidate.edge}`;

function pendingRequired(scoped: readonly Candidate[]): readonly Candidate[] {
  const required = scoped.filter((candidate) => candidate.required);
  const sources = [...new Set(required.map((candidate) => candidate.source))];
  if (sources.length > 1) unsupported(`Required exit continuations are pending at several sources (${sources.join(", ")}); they have no defined order`);
  return required;
}

function denialsOf(
  offered: readonly Candidate[],
  scopeViolations: ReadonlyMap<string, ScopeConstraint>,
  permittedKeys: ReadonlySet<string>,
  pending: Candidate | undefined
): ReadonlyMap<string, MoveDenial> {
  const denials = new Map<string, MoveDenial>();
  for (const candidate of offered) {
    const key = candidateKey(candidate);
    const violated = scopeViolations.get(key);
    if (violated) {
      denials.set(key, Object.freeze({ kind: "constraint", scope: violated.scope, description: violated.description }));
    } else if (!candidate.supported) {
      denials.set(key, Object.freeze({ kind: "unsupported", reason: candidate.reason ?? "unsupported movement" }));
    } else if (!permittedKeys.has(key) && pending) {
      denials.set(key, Object.freeze({ kind: "required", candidate: pending, description: requiredDescription(pending) }));
    }
  }
  return denials;
}

function evaluate(model: UjgModel, configuration: Configuration, rules: readonly MoveRule[]): Evaluation {
  const constraints = collectConstraints(rules, configuration);
  const suspended = suspendedMap(constraints);
  const offered = Object.freeze(
    rules.flatMap((rule) =>
      rule.candidates(model, configuration)
        .filter((candidate) => !suspended.has(candidate.sourceVertex))
        .map((candidate) => protectSuspended(model, configuration, rule, candidate, suspended))
    ).sort(compareCandidates).map((item) => Object.freeze(item))
  );
  const scoped: Candidate[] = [];
  const scopeViolations = new Map<string, ScopeConstraint>();
  for (const candidate of offered) {
    const violated = constraints.find((constraint) => !withinScope(configuration, candidate.source, constraint.scope));
    if (violated) scopeViolations.set(candidateKey(candidate), violated);
    else scoped.push(candidate);
  }
  const required = pendingRequired(scoped);
  const permitted = Object.freeze(required.length ? required : scoped);
  return { offered, permitted, denials: denialsOf(offered, scopeViolations, new Set(permitted.map(candidateKey)), required[0]) };
}

const sameRetainedSource = (suspended: JourneyOccurrence, after: JourneyOccurrence | undefined) =>
  after?.journey === suspended.journey && after.vertexOccurrence === suspended.vertexOccurrence && after.status === "active";

const sameInvocation = (invoked: JourneyOccurrence, after: JourneyOccurrence) =>
  after.journey === invoked.journey && after.status === "active"
    && after.invokedFrom?.edge === invoked.invokedFrom!.edge && after.invokedFrom?.source === invoked.invokedFrom!.source;

/**
 * 9a: cancellation by departure (§7), established from the declared movement and both configurations: a supported
 * OutgoingTransition from inside the invocation removed the invoked Journey and everything its departure leaves.
 */
function cancelledByDeparture(model: UjgModel, before: Configuration, after: Configuration, invoked: JourneyOccurrence, candidate: Candidate): boolean {
  const declared = model.entryTransitions.get(candidate.edge)?.kind === "outgoing";
  const inside = ancestry(before, candidate.source).some((item) => item.id === invoked.id);
  const sourceLeft = ![...after.journeys.values()].some((item) => item.vertexOccurrence === invoked.invokedFrom!.source);
  return declared && inside && sourceLeft && departure(before, candidate.source).journeys.every((id) => !after.journeys.has(id));
}

/** How a movement from `before` to `after` breaks one active invocation, if it does. */
function invocationBreach(model: UjgModel, before: Configuration, after: Configuration, invoked: JourneyOccurrence, candidate: Candidate): string | undefined {
  const name = `invocation ${invoked.invokedFrom!.edge} (${invoked.id})`;
  const source = [...before.journeys.values()].find((item) => item.vertexOccurrence === invoked.invokedFrom!.source);
  if (!source || !sameRetainedSource(source, after.journeys.get(source.id))) {
    // 9a: the third outcome, cancellation by departure.
    return cancelledByDeparture(model, before, after, invoked, candidate) ? undefined : `would leave or replace the retained source ${invoked.invokedFrom!.source} of ${name}`;
  }
  const kept = after.journeys.get(invoked.id);
  if (kept) return sameInvocation(invoked, kept) ? undefined : `would alter ${name}`;
  const completed = candidate.source === invoked.id && returnedInvocation(model, candidate, before, after) !== undefined;
  return completed ? undefined : `would end ${name} without a declared Transition to one of its own JourneyExits`;
}

/** D10 (9a): an active invocation is preserved, completed through its own JourneyExit, or cancelled by a supported departure. */
function assertInvocationsPreserved(model: UjgModel, before: Configuration, after: Configuration, candidate: Candidate): Configuration {
  for (const invoked of before.journeys.values()) {
    if (invoked.invokedFrom === undefined) continue;
    const breach = invocationBreach(model, before, after, invoked, candidate);
    if (breach) unsupported(`${candidate.edge} at ${candidate.source} ${breach}; invocation cancellation is not supported`);
  }
  return after;
}

function checkMove(state: Evaluation, candidate: Candidate): MoveCheck {
  const key = candidateKey(candidate);
  const canonical = state.offered.find((item) => candidateKey(item) === key);
  if (!canonical) return { ok: false, denial: Object.freeze({ kind: "not-offered", reason: `Candidate ${candidate.edge} is not offered by the current configuration` }) };
  const denial = state.denials.get(key);
  return denial ? { ok: false, denial } : { ok: true, candidate: canonical };
}

function ruleFor(rules: readonly MoveRule[], candidate: Candidate): MoveRule {
  const rule = rules.find((item) => item.rule === candidate.rule);
  if (!rule) throw new Error(`No rule handles ${candidate.rule} candidates`);
  return rule;
}

export function createKernel9a(model: UjgModel, rules: readonly MoveRule[] = stage9aRules) {
  return Object.freeze({
    candidates: (configuration: Configuration) => evaluate(model, configuration, rules).offered,
    footprint: (configuration: Configuration, candidate: Candidate): Footprint =>
      withExitContinuations(model, configuration, candidate, ruleFor(rules, candidate).footprint(model, configuration, candidate)),
    denialFor(configuration: Configuration, candidate: Candidate) {
      const checked = checkMove(evaluate(model, configuration, rules), candidate);
      return checked.ok ? undefined : checked.denial;
    },
    apply(configuration: Configuration, candidate: Candidate) {
      const checked = checkMove(evaluate(model, configuration, rules), candidate);
      if (!checked.ok) throw new Error(`Candidate ${candidate.edge} is denied: ${checked.denial.kind}`);
      const rule = ruleFor(rules, checked.candidate);
      if (!rule.executable) throw new Error(`No executable rule applies ${checked.candidate.rule} candidates`);
      return assertInvocationsPreserved(model, configuration, rule.apply(model, configuration, checked.candidate), checked.candidate);
    }
  });
}
