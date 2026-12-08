// The semantic kernel: which movements the Graph offers in a configuration, which are permitted under mandatory
// semantic invariants, what applying one does, and what instruction it projects to. It holds no path policy.
import { unsupported } from "../document.js";
import type { Id, UjgModel } from "../model/model.js";
import { candidateKey, compareCandidates, type Candidate, type MoveInstruction, type MoveRule, type ScopeConstraint } from "./candidates.js";
import { emptyConfiguration, withinScope, type Configuration, type OccurrenceId } from "./configuration.js";
import { withExitContinuations, type Footprint } from "./footprint.js";
import { compositionRule } from "./rules/composition.js";
import { adjacencyRule, entryTransitionRule, stateCollectionRule } from "./rules/discovery.js";
import { exitContinuationRule } from "./rules/exit-continuation.js";
import { invocationRule } from "./rules/invocation.js";
import { transitionRule } from "./rules/transition.js";
import { activateComposite, activateRoot } from "./scope.js";

export const defaultRules: readonly MoveRule[] = Object.freeze([
  transitionRule, exitContinuationRule, compositionRule, invocationRule, entryTransitionRule, adjacencyRule, stateCollectionRule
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

/** The kernel as resolvers see it: activation, structural and permitted moves, blockers, footprints and application. */
export type KernelView = Readonly<{
  open(open: OpenRef): Configuration;
  candidates(configuration: Configuration): readonly Candidate[];
  permittedMoves(configuration: Configuration): readonly Candidate[];
  completionBlocker(configuration: Configuration): CompletionBlocker | undefined;
  footprint(configuration: Configuration, candidate: Candidate): Footprint;
  apply(configuration: Configuration, candidate: Candidate): Configuration;
}>;

/** Internal kernel contract used by core replay and compilation: extends `KernelView` with denial diagnostics and lowering instructions. */
export type SemanticKernel = KernelView & Readonly<{
  denialFor(configuration: Configuration, candidate: Candidate): MoveDenial | undefined;
  instruction(configuration: Configuration, candidate: Candidate): MoveInstruction;
}>;

const activeConstraints = (rules: readonly MoveRule[], configuration: Configuration): readonly ScopeConstraint[] =>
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

function candidatesFrom(model: UjgModel, configuration: Configuration, rules: readonly MoveRule[], constraints: readonly ScopeConstraint[]): readonly Candidate[] {
  const suspended = suspendedMap(constraints);
  const offered = rules.flatMap((rule) =>
    rule.candidates(model, configuration)
      .filter((candidate) => !suspended.has(candidate.sourceVertex))
      .map((candidate) => protectSuspended(model, configuration, rule, candidate, suspended))
  );
  return Object.freeze(offered.sort(compareCandidates).map((item) => Object.freeze(item)));
}

const candidatesWith = (model: UjgModel, configuration: Configuration, rules: readonly MoveRule[]): readonly Candidate[] =>
  candidatesFrom(model, configuration, rules, activeConstraints(rules, configuration));

function permittedFrom(all: readonly Candidate[], constraints: readonly ScopeConstraint[], configuration: Configuration): readonly Candidate[] {
  const scoped = constraints.length
    ? all.filter((candidate) => constraints.every((constraint) => withinScope(configuration, candidate.source, constraint.scope)))
    : all;
  const required = scoped.filter((candidate) => candidate.required);
  return Object.freeze(required.length ? required : scoped);
}

function permittedWith(model: UjgModel, configuration: Configuration, rules: readonly MoveRule[]): readonly Candidate[] {
  const constraints = activeConstraints(rules, configuration);
  return permittedFrom(candidatesFrom(model, configuration, rules, constraints), constraints, configuration);
}

function completionBlockerWith(model: UjgModel, configuration: Configuration, rules: readonly MoveRule[]): CompletionBlocker | undefined {
  const constraints = activeConstraints(rules, configuration);
  const required = permittedFrom(candidatesFrom(model, configuration, rules, constraints), constraints, configuration).find((candidate) => candidate.required);
  if (required) return Object.freeze({ kind: "required", candidate: required, description: `the required exit continuation ${required.edge}` });
  const [constraint] = constraints;
  if (constraint) return Object.freeze({ kind: "constraint", scope: constraint.scope, description: constraint.description });
  return undefined;
}

type MoveCheck = Readonly<{ ok: true; candidate: Candidate }> | Readonly<{ ok: false; denial: MoveDenial }>;

function checkMove(model: UjgModel, configuration: Configuration, candidate: Candidate, rules: readonly MoveRule[]): MoveCheck {
  const constraints = activeConstraints(rules, configuration);
  const all = candidatesFrom(model, configuration, rules, constraints);
  const canonical = all.find((item) => candidateKey(item) === candidateKey(candidate));
  if (!canonical) return { ok: false, denial: Object.freeze({ kind: "not-offered", reason: `Candidate ${candidate.edge} is not offered by the current configuration` }) };
  const violated = constraints.find((constraint) => !withinScope(configuration, canonical.source, constraint.scope));
  if (violated) return { ok: false, denial: Object.freeze({ kind: "constraint", scope: violated.scope, description: violated.description }) };
  if (!canonical.supported) return { ok: false, denial: Object.freeze({ kind: "unsupported", reason: canonical.reason ?? "unsupported movement" }) };
  const required = permittedFrom(all, constraints, configuration).filter((item) => item.required);
  if (required.length && !required.some((item) => candidateKey(item) === candidateKey(canonical))) {
    return { ok: false, denial: Object.freeze({ kind: "required", candidate: required[0], description: `the required exit continuation ${required[0].edge}` }) };
  }
  return { ok: true, candidate: canonical };
}

function denialWith(model: UjgModel, configuration: Configuration, candidate: Candidate, rules: readonly MoveRule[]): MoveDenial | undefined {
  const checked = checkMove(model, configuration, candidate, rules);
  return checked.ok ? undefined : checked.denial;
}

function denialMessage(candidate: Candidate, denial: MoveDenial): string {
  if (denial.kind === "not-offered") return denial.reason;
  if (denial.kind === "constraint") return `Candidate ${candidate.edge} at ${candidate.source} is not permitted while ${denial.description} is active`;
  if (denial.kind === "unsupported") return `Candidate ${candidate.edge} is not supported: ${denial.reason}`;
  return `Candidate ${candidate.edge} at ${candidate.source} is not permitted while ${denial.description} is pending`;
}

function applyWith(model: UjgModel, configuration: Configuration, candidate: Candidate, rules: readonly MoveRule[]): Configuration {
  const checked = checkMove(model, configuration, candidate, rules);
  if (!checked.ok) throw new Error(denialMessage(candidate, checked.denial));
  const rule = rules.find((item) => item.rule === checked.candidate.rule);
  if (!rule?.apply) throw new Error(`No rule applies ${checked.candidate.rule} candidates`);
  return rule.apply(model, configuration, checked.candidate);
}

function footprintWith(model: UjgModel, configuration: Configuration, candidate: Candidate, rules: readonly MoveRule[]): Footprint {
  const rule = rules.find((item) => item.rule === candidate.rule);
  if (!rule) throw new Error(`No rule defines footprint for ${candidate.rule} candidates`);
  return withExitContinuations(model, configuration, candidate, rule.footprint(model, configuration, candidate));
}

function instructionWith(model: UjgModel, configuration: Configuration, candidate: Candidate, rules: readonly MoveRule[]): MoveInstruction {
  const rule = rules.find((item) => item.rule === candidate.rule);
  if (!rule?.instruction) unsupported(`${candidate.edge}: ${candidate.rule} movements have no execution instruction`);
  return rule.instruction(model, configuration, candidate);
}

function openWith(model: UjgModel, open: OpenRef): Configuration {
  const select = new Map(Object.entries(open.select ?? {}));
  if (model.entries.has(open.entry)) return activateRoot(model, emptyConfiguration, open.entry, select).configuration;
  if (model.vertices.get(open.entry)?.kind === "composite" && model.vertices.get(open.entry)!.journey === undefined) {
    return activateComposite(model, emptyConfiguration, open.entry, select).configuration;
  }
  return unsupported(`${open.entry} is neither a JourneyEntry nor a CompositeState outside every Journey; it cannot be opened`);
}

/** Every structural candidate of the active configuration, supported or not, in a stable order. */
export const candidates = (model: UjgModel, configuration: Configuration): readonly Candidate[] => candidatesWith(model, configuration, defaultRules);

/** Candidates permitted right now under active scope constraints and required-movement precedence. */
export const permittedMoves = (model: UjgModel, configuration: Configuration): readonly Candidate[] => permittedWith(model, configuration, defaultRules);

/** Applies a candidate that the current configuration permits and this binding supports. */
export const apply = (model: UjgModel, configuration: Configuration, candidate: Candidate): Configuration => applyWith(model, configuration, candidate, defaultRules);

/** Structural footprint of a candidate, including parent scopes left by triggered exit continuations. */
export const footprint = (model: UjgModel, configuration: Configuration, candidate: Candidate): Footprint => footprintWith(model, configuration, candidate, defaultRules);

export function createKernel(model: UjgModel, rules: readonly MoveRule[] = defaultRules): SemanticKernel {
  return Object.freeze({
    open: (open: OpenRef) => openWith(model, open),
    candidates: (configuration: Configuration) => candidatesWith(model, configuration, rules),
    permittedMoves: (configuration: Configuration) => permittedWith(model, configuration, rules),
    completionBlocker: (configuration: Configuration) => completionBlockerWith(model, configuration, rules),
    footprint: (configuration: Configuration, candidate: Candidate) => footprintWith(model, configuration, candidate, rules),
    apply: (configuration: Configuration, candidate: Candidate) => applyWith(model, configuration, candidate, rules),
    denialFor: (configuration: Configuration, candidate: Candidate) => denialWith(model, configuration, candidate, rules),
    instruction: (configuration: Configuration, candidate: Candidate) => instructionWith(model, configuration, candidate, rules)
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
