// The semantic kernel: structural discovery, central invariant enforcement, permitted moves, footprints,
// observable leaves, rule application and lowering-instruction projection. It holds no path policy.
import { unsupported } from "../document.js";
import type { Id, UjgModel } from "../model/model.js";
import { candidateKey, compareCandidates, type Candidate, type MoveInstruction, type MoveRule, type ScopeConstraint } from "./candidates.js";
import { currentLeaves, emptyConfiguration, withinScope, type Configuration, type JourneyOccurrence, type OccurrenceId } from "./configuration.js";
import { withExitContinuations, type Footprint } from "./footprint.js";
import { adjacencyRule } from "./rules/adjacency.js";
import { compositionRule } from "./rules/composition.js";
import { stateCollectionRule } from "./rules/discovery.js";
import { exitContinuationRule } from "./rules/exit-continuation.js";
import { invocationRule } from "./rules/invocation.js";
import { outgoingRule } from "./rules/outgoing.js";
import { transitionRule } from "./rules/transition.js";
import { activateComposite, activateRoot } from "./scope.js";
import { returnedInvocation } from "./walk.js";

export const defaultRules: readonly MoveRule[] = Object.freeze([
  transitionRule, exitContinuationRule, compositionRule, invocationRule, outgoingRule, adjacencyRule, stateCollectionRule
]);

/** Why a configuration cannot cleanly end, open or arrive yet: a pending required movement or active scope constraint. */
export type CompletionBlocker =
  | Readonly<{ kind: "required"; candidate: Candidate; description: string }>
  | Readonly<{ kind: "constraint"; scope: OccurrenceId; description: string }>;

/** Why a movement cannot currently be applied to a configuration. */
export type MoveDenial =
  | Readonly<{ kind: "not-offered"; reason: string }>
  | Readonly<{ kind: "constraint"; scope: OccurrenceId; description: string }>
  | Readonly<{ kind: "unsupported"; reason: string }>
  | Readonly<{ kind: "required"; candidate: Candidate; description: string }>;

/** What an independent arrival activates: a JourneyEntry, or a CompositeState no Journey owns, with child entries. */
export type OpenRef = Readonly<{ entry: Id; select?: Readonly<Record<Id, Id>> }>;

/** The kernel as resolvers see it: Graph discovery and legal movement over configurations. */
export type KernelView = Readonly<{
  open(open: OpenRef): Configuration;
  candidates(configuration: Configuration): readonly Candidate[];
  permittedMoves(configuration: Configuration): readonly Candidate[];
  completionBlocker(configuration: Configuration): CompletionBlocker | undefined;
  footprint(configuration: Configuration, candidate: Candidate): Footprint;
  apply(configuration: Configuration, candidate: Candidate): Configuration;
}>;

/** Internal compiler/replay kernel contract: adds authoritative observations, denial diagnostics and lowering instructions. */
export type SemanticKernel = KernelView & Readonly<{
  observableLeaves(configuration: Configuration): readonly JourneyOccurrence[];
  denialFor(configuration: Configuration, candidate: Candidate): MoveDenial | undefined;
  instruction(configuration: Configuration, candidate: Candidate): MoveInstruction;
}>;

type Evaluation = Readonly<{
  offered: readonly Candidate[];
  permitted: readonly Candidate[];
  denials: ReadonlyMap<string, MoveDenial>;
  blocker?: CompletionBlocker;
}>;

type MoveCheck = Readonly<{ ok: true; candidate: Candidate }> | Readonly<{ ok: false; denial: MoveDenial }>;

const collectConstraints = (rules: readonly MoveRule[], configuration: Configuration): readonly ScopeConstraint[] =>
  rules.flatMap((rule) => rule.constraints?.(configuration) ?? []);

const suspendedMap = (constraints: readonly ScopeConstraint[]): ReadonlyMap<OccurrenceId, ScopeConstraint> =>
  new Map(constraints.flatMap((constraint) => constraint.suspended.map((vertex) => [vertex, constraint] as const)));

function protectSuspended(
  model: UjgModel,
  configuration: Configuration,
  rule: MoveRule,
  candidate: Candidate,
  suspended: ReadonlyMap<OccurrenceId, ScopeConstraint>
): Candidate {
  if (!candidate.supported || !suspended.size) return candidate;
  for (const id of rule.footprint(model, configuration, candidate).writes) {
    const vertex = configuration.journeys.get(id)?.vertexOccurrence;
    const blocker = vertex === undefined ? undefined : suspended.get(vertex);
    if (blocker) return { ...candidate, supported: false, reason: `leaving suspended source ${id} while ${blocker.description} is active is not supported` };
  }
  return candidate;
}

const requiredDescription = (candidate: Candidate) => `the required exit continuation ${candidate.edge}`;

/**
 * The pending required exit continuations, all at one source. Only movement into a JourneyExit exits a Journey, it
 * exits only its own source, and a pending continuation is taken before any other movement, so continuations never
 * pend at two sources at once. Pending at several, they would need an order this binding does not define.
 */
function pendingRequired(scoped: readonly Candidate[]): readonly Candidate[] {
  const required = scoped.filter((candidate) => candidate.required);
  const sources = [...new Set(required.map((candidate) => candidate.source))];
  if (sources.length > 1) unsupported(`Required exit continuations are pending at several sources (${sources.join(", ")}); they have no defined order`);
  return required;
}

/** Authoritative denial map for every offered candidate, preserving precedence: active constraint, then support, then required continuation. */
function denialsOf(
  offered: readonly Candidate[],
  scopeViolations: ReadonlyMap<string, ScopeConstraint>,
  permittedKeys: ReadonlySet<string>,
  pendingRequired: Candidate | undefined
): ReadonlyMap<string, MoveDenial> {
  const denials = new Map<string, MoveDenial>();
  for (const candidate of offered) {
    const key = candidateKey(candidate);
    const violated = scopeViolations.get(key);
    if (violated) {
      denials.set(key, Object.freeze({ kind: "constraint", scope: violated.scope, description: violated.description }));
    } else if (!candidate.supported) {
      denials.set(key, Object.freeze({ kind: "unsupported", reason: candidate.reason ?? "unsupported movement" }));
    } else if (!permittedKeys.has(key) && pendingRequired) {
      denials.set(key, Object.freeze({ kind: "required", candidate: pendingRequired, description: requiredDescription(pendingRequired) }));
    }
  }
  return denials;
}

/** Single authoritative evaluation of candidates, scope restrictions, required precedence, denials and completion blocker. */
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
  const denials = denialsOf(offered, scopeViolations, new Set(permitted.map(candidateKey)), required[0]);
  const blocker: CompletionBlocker | undefined = required.length
    ? Object.freeze({ kind: "required", candidate: required[0], description: requiredDescription(required[0]) })
    : constraints.length
      ? Object.freeze({ kind: "constraint", scope: constraints[0].scope, description: constraints[0].description })
      : undefined;
  return { offered, permitted, denials, ...(blocker ? { blocker } : {}) };
}

const sameRetainedSource = (suspended: JourneyOccurrence, after: JourneyOccurrence | undefined) =>
  after?.journey === suspended.journey && after.vertexOccurrence === suspended.vertexOccurrence && after.status === "active";

const sameInvocation = (invoked: JourneyOccurrence, after: JourneyOccurrence) =>
  after.journey === invoked.journey && after.status === "active"
    && after.invokedFrom?.edge === invoked.invokedFrom!.edge && after.invokedFrom?.source === invoked.invokedFrom!.source;

/** How a movement from `before` to `after` breaks one active invocation, if it does. */
function invocationBreach(model: UjgModel, before: Configuration, after: Configuration, invoked: JourneyOccurrence, candidate: Candidate): string | undefined {
  const name = `invocation ${invoked.invokedFrom!.edge} (${invoked.id})`;
  const source = [...before.journeys.values()].find((item) => item.vertexOccurrence === invoked.invokedFrom!.source);
  if (!source || !sameRetainedSource(source, after.journeys.get(source.id))) return `would leave or replace the retained source ${invoked.invokedFrom!.source} of ${name}`;
  const kept = after.journeys.get(invoked.id);
  if (kept) return sameInvocation(invoked, kept) ? undefined : `would alter ${name}`;
  const completed = candidate.source === invoked.id && returnedInvocation(model, candidate, before, after) !== undefined;
  return completed ? undefined : `would end ${name} without a declared Transition to one of its own JourneyExits`;
}

/**
 * D10, checked where every movement is applied: an active invocation stays intact, and its retained source exactly as
 * suspended, until the invoked Journey itself takes a declared Transition to one of its own JourneyExits.
 */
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

function denialMessage(candidate: Candidate, denial: MoveDenial): string {
  if (denial.kind === "not-offered") return denial.reason;
  if (denial.kind === "constraint") return `Candidate ${candidate.edge} at ${candidate.source} is not permitted while ${denial.description} is active`;
  if (denial.kind === "unsupported") return `Candidate ${candidate.edge} is not supported: ${denial.reason}`;
  return `Candidate ${candidate.edge} at ${candidate.source} is not permitted while ${denial.description} is pending`;
}

function ruleFor(rules: readonly MoveRule[], candidate: Candidate): MoveRule {
  const rule = rules.find((item) => item.rule === candidate.rule);
  if (!rule) throw new Error(`No rule handles ${candidate.rule} candidates`);
  return rule;
}

function openConfiguration(model: UjgModel, open: OpenRef): Configuration {
  const select = new Map(Object.entries(open.select ?? {}));
  if (model.entries.has(open.entry)) return activateRoot(model, emptyConfiguration, open.entry, select).configuration;
  if (model.vertices.get(open.entry)?.kind === "composite" && model.vertices.get(open.entry)!.journey === undefined) {
    return activateComposite(model, emptyConfiguration, open.entry, select).configuration;
  }
  return unsupported(`${open.entry} is neither a JourneyEntry nor a CompositeState outside every Journey; it cannot be opened`);
}

/** Active non-composite leaves excluding any vertex stays suspended by active rule constraints. */
export function observableLeaves(configuration: Configuration, rules: readonly MoveRule[] = defaultRules): readonly JourneyOccurrence[] {
  const suspended = new Set(suspendedMap(collectConstraints(rules, configuration)).keys());
  return currentLeaves(configuration, suspended);
}

export function createKernel(model: UjgModel, rules: readonly MoveRule[] = defaultRules): SemanticKernel {
  return Object.freeze({
    open: (open: OpenRef) => openConfiguration(model, open),
    candidates: (configuration: Configuration) => evaluate(model, configuration, rules).offered,
    permittedMoves: (configuration: Configuration) => evaluate(model, configuration, rules).permitted,
    completionBlocker: (configuration: Configuration) => evaluate(model, configuration, rules).blocker,
    observableLeaves: (configuration: Configuration) => observableLeaves(configuration, rules),
    footprint: (configuration: Configuration, candidate: Candidate) =>
      withExitContinuations(model, configuration, candidate, ruleFor(rules, candidate).footprint(model, configuration, candidate)),
    denialFor(configuration: Configuration, candidate: Candidate) {
      const checked = checkMove(evaluate(model, configuration, rules), candidate);
      return checked.ok ? undefined : checked.denial;
    },
    apply(configuration: Configuration, candidate: Candidate) {
      const checked = checkMove(evaluate(model, configuration, rules), candidate);
      if (!checked.ok) throw new Error(denialMessage(candidate, checked.denial));
      const rule = ruleFor(rules, checked.candidate);
      if (!rule.executable) throw new Error(`No executable rule applies ${checked.candidate.rule} candidates`);
      return assertInvocationsPreserved(model, configuration, rule.apply(model, configuration, checked.candidate), checked.candidate);
    },
    instruction(configuration: Configuration, candidate: Candidate) {
      const rule = ruleFor(rules, candidate);
      if (!rule.executable) unsupported(`${candidate.edge}: ${candidate.rule} movements have no execution instruction`);
      return rule.instruction(model, configuration, candidate);
    }
  });
}

/** Narrows an internal `SemanticKernel` to the resolver-facing `KernelView`. */
export function asKernelView(kernel: SemanticKernel): KernelView {
  return Object.freeze({
    open: kernel.open,
    candidates: kernel.candidates,
    permittedMoves: kernel.permittedMoves,
    completionBlocker: kernel.completionBlocker,
    footprint: kernel.footprint,
    apply: kernel.apply
  });
}

export const kernelView = (model: UjgModel, rules: readonly MoveRule[] = defaultRules): KernelView => asKernelView(createKernel(model, rules));

/** Every structural candidate of the active configuration, supported or not, in a stable order. */
export const candidates = (model: UjgModel, configuration: Configuration): readonly Candidate[] => evaluate(model, configuration, defaultRules).offered;

/** Candidates permitted right now under active scope constraints and required-movement precedence. */
export const permittedMoves = (model: UjgModel, configuration: Configuration): readonly Candidate[] => evaluate(model, configuration, defaultRules).permitted;

/** Applies a candidate that the current configuration permits and this binding supports. */
export const apply = (model: UjgModel, configuration: Configuration, candidate: Candidate): Configuration => createKernel(model).apply(configuration, candidate);
