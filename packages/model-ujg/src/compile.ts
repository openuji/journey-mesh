// The editor's-draft compiler: build the model, let the selected resolver state what is intended, apply it to the
// experience as the Graph permits, lower the instructions that were made, then run selected check providers. The Scenario
// resolver is built in and the default; others and check providers come from model extensions or the caller. Where the
// built-in resolver lacks concrete information, it is read once, kept in order, and given back to resolve offline.
import { immutableJourneyPlan, type EntryTarget, type JourneyPlan, type JourneySourceReferences, type PlanCheck } from "@journey-mesh/execution-model";
import { canonicalJson } from "@journey-mesh/core";
import type { PathFrontier, PathStop, RecognizedMembers, RecognizedSelection, ResolvedPath, ResolvedStep, ResolverSelection } from "@journey-mesh/plugin";
import { digestOf } from "@journey-mesh/plugin/node";

import { acquiredInput, type ReadingOrder } from "./acquisition.js";
import { combineUjgDocumentGraphs } from "./imports.js";
import type { RepresentationInput } from "./representation.js";
import type { ResolvedUjgDocumentGraph } from "./document.js";
import { invalid, snapshot, unsupported } from "./errors.js";
import { completeMovement, entryTargetOf, lowerStep, type LowerContext } from "./lowering/lower.js";
import { lowerRecognition, lowerSelection } from "./lowering/recognition.js";
import { checkId } from "./lowering/refs.js";
import { entryOpeningFor } from "./lowering/resolvers/entry-binding.js";
import type { UjgModel } from "./model/model.js";
import { collectChecks, type CheckProvider, type PlannedCheck } from "./planner/checks.js";
import type { ConditionAssumptions } from "./planner/conditions.js";
import { Experience, type Emitted } from "./planner/experience.js";
import { describeFrontier, type ConcreteFrontier } from "./planner/frontier.js";
import { createKernel, type SemanticKernel } from "./planner/kernel.js";
import { applyProposals } from "./planner/proposals.js";
import type { PlannedEvidence, Resolver } from "./planner/resolver.js";
import { scenarioAuthority, type ScenarioAuthority } from "./planner/authority.js";
import { resolveScenario, type Resolution } from "./planner/scenario.js";
import { scenarioOptions, type ParsedScenarioOptions } from "./planner/scenario-options.js";
import { whereOf } from "./planner/walk.js";
import { buildUjgModel } from "./versions/ed/build.js";
import { specCommit, specVersion } from "./versions/ed/terms.js";

export type CompileUjgJourneyPlanOptions = {
  /** What the resolver plans from: a Scenario IRI for the built-in Scenario resolver. */
  journeyId?: string;
  /** Expected structure, recognition and selector information, supplied without physical discovery. */
  representation?: RepresentationInput;
  /** Validated additional document snapshots available to selectors; authored input is never edited. */
  availableDefinitions?: readonly ResolvedUjgDocumentGraph[];
  documentUrl?: URL | string;
  /**
   * The resolver that proposes the paths, by name, with its named policies. Omitted, the built-in
   * Scenario resolver with its defaults. A selection names a resolver and its named policies, never a path.
   */
  resolver?: ResolverSelection;
  /** Resolvers available by name besides the built-in `scenario`, such as a model extension's. */
  resolvers?: Readonly<Record<string, Resolver>>;
  /** Check providers to run on the resolved path, by name. */
  checks?: readonly string[];
  /** Check providers available by name, such as a model extension's. */
  checkProviders?: Readonly<Record<string, CheckProvider>>;
  /** Optional Scenario-scoped boolean premises supplementing intended Conditions (Scenario resolver only). */
  conditionAssumptions?: ConditionAssumptions;
  /**
   * What was read for this path when it was materialised, in order. Each is given to the request it was read for, and
   * resolution refuses one that is missing, unused or was read for a different request.
   */
  acquired?: readonly Acquisition[];
  /** The AdjacentTransitions that are the order in which a page shows the members of a collection. */
  readingOrder?: ReadingOrder;
};

type Recognized = RecognizedMembers | RecognizedSelection;

/** What a page showed at one request of a resolution: the frontier it was made at, after `at` steps. */
export type Acquisition = Readonly<{ at: number; frontier: ConcreteFrontier; recognized: Recognized }>;

/**
 * A path and, when it is not complete, the frontier it ended at. `stoppedAt` is the last thing its session did, which is
 * where a page is read for what the frontier lacks.
 */
export type ResolvedEdPath = Omit<ResolvedPath, "frontier" | "acquired"> & Readonly<{
  frontier?: ConcreteFrontier;
  stoppedAt?: EntryTarget;
  acquired?: readonly Acquisition[];
}>;

/** A path whose frontier is also, where an executor can be asked for it, what that executor is asked. */
export type AcquiringEdPath = ResolvedEdPath & Readonly<{ acquisition?: PathFrontier }>;

/** Identifies this binding of the pinned editor's draft. */
export const compilerId = `ujg:ed@${specCommit.slice(0, 12)}`;

/** The path with what the document graph declares for performing its movements. */
export function compileEdJourneyPlan(graph: ResolvedUjgDocumentGraph, options: CompileUjgJourneyPlanOptions = {}): JourneyPlan {
  const model = buildUjgModel(combineUjgDocumentGraphs(graph, options.availableDefinitions));
  return planOf(model, pathOf(model, options));
}

/**
 * The plan of a path that is resolved already, which `graph` completes: the graph the path was resolved from, with
 * what it declares for performing its movements added to it. Nothing about the path is resolved again.
 */
export function completeEdJourneyPlan(graph: ResolvedUjgDocumentGraph, path: ResolvedEdPath, options: CompileUjgJourneyPlanOptions = {}): JourneyPlan {
  const model = buildUjgModel(combineUjgDocumentGraphs(graph, options.availableDefinitions));
  if (path.source?.documentId !== model.documentId) invalid(`A path of ${path.source?.documentId} cannot be completed by ${model.documentId}`);
  return planOf(model, path);
}

function planOf(model: UjgModel, { steps, frontier, stoppedAt: _stoppedAt, acquired: _acquired, ...path }: ResolvedEdPath): JourneyPlan {
  if (frontier) refuseFrontier(frontier);
  return immutableJourneyPlan({ ...path, operations: steps.map((step) => step.kind === "required-movement" ? completeMovement(model, step) : step) });
}

/** A plan is complete, and a frontier is where a path is not: only resolving the path reports it, and acquires what it names. */
export const refuseFrontier = (frontier: ConcreteFrontier): never => unsupported(`The path needs concrete information from the application at ${describeFrontier(frontier)}`);

/**
 * The path alone: each movement that takes user interaction is still open. It may end at a frontier instead, where
 * concrete information is missing.
 */
export function resolveEdJourneyPath(graph: ResolvedUjgDocumentGraph, options: CompileUjgJourneyPlanOptions = {}): ResolvedEdPath {
  return snapshot(pathOf(buildUjgModel(combineUjgDocumentGraphs(graph, options.availableDefinitions)), options));
}

/**
 * The path resolved forward. At each frontier `acquire` is given what was resolved since the one before and what an
 * executor is asked there, and resolution goes on with what it reads; without `acquire` the path ends at the first. What
 * nothing can observe is refused here, and not when the path is only resolved.
 */
export async function acquireEdJourneyPath(
  graph: ResolvedUjgDocumentGraph,
  options: CompileUjgJourneyPlanOptions = {},
  acquire?: (stop: PathStop) => Promise<Recognized>
): Promise<AcquiringEdPath> {
  const model = buildUjgModel(combineUjgDocumentGraphs(graph, options.availableDefinitions));
  // A recorded path is resolved from what was read for it, and nothing is read for it again.
  if (options.acquired) return snapshot(pathOf(model, options));
  const resolution = resolving(model, options);
  let next = resolution.next();
  let handed = 0;
  while (!next.done) {
    const stop = next.value;
    const path = stop.path();
    const request = requestOf(model, stop, path);
    if (!acquire) return snapshot({ ...path, ...request });
    if (!stop.resumable) unsupported(`A resolver which states whole paths cannot go past information it lacks, at ${describeFrontier(stop.gap)}`);
    if (!request.acquisition) return refuseFrontier(stop.gap);
    const answer = await acquire(snapshot({ source: path.source, steps: path.steps.slice(handed), frontier: request.acquisition }));
    handed = path.steps.length;
    next = resolution.next(answer);
  }
  return snapshot(next.value);
}

/** A resolution that has stopped for information, after `at` steps: an answer takes it further, where it can be. */
type Stop = Readonly<{
  at: number;
  gap: ConcreteFrontier;
  resumable: boolean;
  /** How the members its session is in are targeted now, which the request is made with. */
  located: Emitted["recognition"];
  /** The path as far as it goes. */
  path: () => ResolvedEdPath;
}>;

/** The path of a resolution that reads nothing: it takes what was recorded, and ends at a frontier where nothing was. */
function pathOf(model: UjgModel, options: CompileUjgJourneyPlanOptions): ResolvedEdPath {
  const recorded = options.acquired;
  const resolution = resolving(model, options);
  let taken = 0;
  let next = resolution.next();
  while (!next.done) {
    next = resolution.next(recorded && recordedFor(recorded[taken++], next.value));
  }
  const unused = recorded?.[taken];
  if (unused) unsupported(`What was recorded for ${describeFrontier(unused.frontier)} was never asked for: materialise again`);
  return next.value;
}

/** The recorded answer to this request, which has to be the one it was read for. */
function recordedFor(entry: Acquisition | undefined, { at, gap }: Stop): Recognized {
  if (!entry) return unsupported(`Nothing was recorded for ${describeFrontier(gap)}: materialise again`);
  if (entry.at !== at || canonicalJson(entry.frontier) !== canonicalJson(gap)) {
    unsupported(`What was recorded next was read for ${describeFrontier(entry.frontier)}, but ${describeFrontier(gap)} is asked for now: materialise again`);
  }
  return entry.recognized;
}

/** What an executor is asked at a stop, on the page its session is on. */
function requestOf(model: UjgModel, { gap, located }: Stop, { stoppedAt }: ResolvedEdPath): Readonly<{ acquisition?: PathFrontier }> {
  if (!stoppedAt) return {};
  const asked = gap.kind === "selection" ? { selection: lowerSelection(model, gap, located) } : { recognition: lowerRecognition(model, { ...gap, arrival: gap.kind === "arrival" }, located) };
  return { acquisition: { target: stoppedAt, ...asked } };
}

/** What is kept of an answer. Where focus was is nothing that is resolved from, and differs between input modes. */
const kept = (recognized: Recognized): Recognized =>
  "arrival" in recognized && recognized.arrival ? { ...recognized, arrival: { intended: recognized.arrival.intended } } : recognized;

/** The built-in Scenario resolution with its authority, or a resolver bound with its policies; `name` is what selected it. */
type SelectedResolver = Readonly<{ name: string }> & (
  | Readonly<{ authority: ScenarioAuthority; parsed: ParsedScenarioOptions }>
  | Readonly<{ resolver: Resolver }>
);

type Started = Readonly<{ experience: Experience; resolution: Resolution; names: readonly string[]; resumable: boolean }>;

/** The selected resolver over a new experience: what it resolves into, and whether it can go on past what it lacks. */
function start(model: UjgModel, kernel: SemanticKernel, selected: SelectedResolver, options: CompileUjgJourneyPlanOptions): Started {
  if (!("resolver" in selected)) {
    const experience = new Experience(model, kernel, { name: selected.name }, selected.parsed.completion);
    return { experience, resolution: resolveScenario(experience, selected.authority, selected.parsed), names: [selected.authority.scenario], resumable: true };
  }
  const { name, resolver } = selected;
  const proposals = resolver.resolve({
    model, kernel,
    ...(options.journeyId === undefined ? {} : { selection: options.journeyId }),
    ...(options.resolver?.options === undefined ? {} : { options: options.resolver.options })
  });
  const experience = new Experience(model, kernel, { name, ...(resolver.policies ? { policies: resolver.policies } : {}) });
  const resolution = applyProposals(experience, name, proposals);
  // The proposals are read when the resolution starts, so that their names are known to be there.
  return { experience, resolution, names: Array.isArray(proposals) ? proposals.map((proposal) => proposal?.name) : [], resumable: false };
}

/** The one resolution: it stops at each frontier it reaches and goes on with an answer. Given none, it ends there. */
function* resolving(model: UjgModel, options: CompileUjgJourneyPlanOptions): Generator<Stop, ResolvedEdPath, Recognized | undefined> {
  const selected = selectResolver(model, options);
  const checkProviders = selectCheckProviders(options);
  const { experience, resolution, names, resumable } = start(model, createKernel(model, options.representation), selected, options);
  const acquired: Acquisition[] = [];
  const steps: ResolvedStep[] = [];
  /** Each instruction is lowered once, when a path first includes it. */
  const lowered = (evidence: PlannedEvidence, stopped?: Readonly<{ frontier: ConcreteFrontier; last?: Emitted }>): ResolvedEdPath => {
    for (const item of experience.instructions.slice(steps.length)) steps.push(stepFor(model, item, steps.length));
    const own = { ...evidence, ...experience.evidence() };
    const identity = identityOf(selected.name, names, own, options.representation !== undefined || acquired.length ? steps : undefined);
    const checks = stopped ? [] : collectChecks(model, experience.moves, checkProviders).map((check, sequence) => lowerCheck(model, check, steps, sequence));
    return {
      id: `${model.documentId}:plan:ujg-ed:${names.join("+")}`,
      source: { model: "ujg", documentId: model.documentId, references: { ...identity, ...own } },
      steps: [...steps],
      ...(stopped ? { frontier: stopped.frontier } : {}),
      ...(stopped?.last ? { stoppedAt: stoppedAtOf(model, experience.instructions, stopped.last) } : {}),
      ...(acquired.length ? { acquired: [...acquired] } : {}),
      ...(checks.length ? { checks } : {})
    };
  };
  let next = resolution.next();
  while (!next.done) {
    const { gap, evidence = {} } = next.value;
    const { last, located } = experience.stopAt(gap);
    const at = experience.instructions.length;
    const path = () => lowered(evidence, { frontier: gap, ...(last ? { last } : {}) });
    const recognized = yield { at, gap, resumable, located, path };
    if (!recognized || !resumable) return path();
    acquired.push({ at, frontier: gap, recognized: kept(recognized) });
    experience.acquire(gap, acquiredInput(model, gap, recognized, options.readingOrder));
    next = resolution.next();
  }
  return lowered(next.value);
}

/**
 * What identifies this resolution, which no resolver's evidence may claim. Given what a page showed, the digest of what
 * was resolved is part of it: a plan compiled later from the same information has to do the same.
 */
function identityOf(resolver: string, proposals: readonly string[], evidence: JourneySourceReferences, resolved: readonly ResolvedStep[] | undefined): JourneySourceReferences {
  const identity = { specVersion, compilerId, proposals, ...(resolved === undefined ? {} : { resolution: digestOf(resolved) }) };
  for (const key of Object.keys(identity)) if (Object.hasOwn(evidence, key)) unsupported(`Resolver ${resolver}: evidence ${key} is the compiler's own, not a resolver's`);
  return identity;
}

/** The step the frontier's session last took; an observation that waits for its member takes the place after them all. */
function stoppedAtOf(model: UjgModel, instructions: readonly Emitted[], item: Emitted): EntryTarget {
  const index = instructions.indexOf(item);
  return placed(model, item, entryTargetOf(model, item.instruction, contextOf(item, index < 0 ? instructions.length : index)));
}

function selectBuiltinScenario(model: UjgModel, options: CompileUjgJourneyPlanOptions): SelectedResolver {
  const parsed = scenarioOptions(model, options.resolver?.options);
  const selected = (parsed.select ?? []).flatMap((item) => typeof item === "object" && "member" in item ? [{ id: item.member.collection, collection: item.member.collection, locators: [item.member.locator] }] : []);
  return { name: "scenario", parsed, authority: scenarioAuthority(model, options.journeyId, options.conditionAssumptions, parsed.members, selected) };
}

/** The selected resolver: the built-in one, or another bound with its policies. */
function selectResolver(model: UjgModel, options: CompileUjgJourneyPlanOptions): SelectedResolver {
  const resolvers = options.resolvers ?? {};
  if (Object.hasOwn(resolvers, "scenario")) unsupported("Resolver scenario is built in; another resolver cannot take its name");
  const use = options.resolver?.use ?? "scenario";
  const policies = options.resolver?.policies ?? {};
  if (use === "scenario") {
    if (Object.keys(policies).length) unsupported("Resolver scenario has no named policies; it accepts none");
    return selectBuiltinScenario(model, options);
  }
  const available = ["scenario", ...Object.keys(resolvers)];
  if (!Object.hasOwn(resolvers, use)) unsupported(`Unknown resolver ${use}; available: ${available.join(", ")}`);
  const resolver = bindCustomPolicies(use, resolvers[use]!, policies);
  if (options.conditionAssumptions !== undefined) {
    unsupported(`Condition assumptions apply only to the built-in scenario resolver, not ${use}`);
  }
  return { name: use, resolver };
}

function bindCustomPolicies(use: string, resolver: Resolver, policies: Readonly<Record<string, string>>): Resolver {
  if (!Object.keys(policies).length) return resolver;
  if (!resolver.bind) return unsupported(`Resolver ${use} has no named policies; it accepts none`);
  return resolver.bind(policies);
}

function selectCheckProviders(options: CompileUjgJourneyPlanOptions): readonly Readonly<{ name: string; provider: CheckProvider }>[] {
  const selected = options.checks ?? [];
  if (!selected.length) return [];
  const available = options.checkProviders ?? {};
  const seen = new Set<string>();
  return selected.map((name) => {
    if (seen.has(name)) unsupported(`Duplicate check provider ${name}`);
    seen.add(name);
    if (!Object.hasOwn(available, name)) {
      const names = Object.keys(available);
      unsupported(`Unknown check provider ${name}; available: ${names.length ? names.join(", ") : "none"}`);
    }
    return { name, provider: available[name]! };
  });
}

function lowerCheck(model: UjgModel, check: PlannedCheck, steps: readonly ResolvedStep[], sequence: number): PlanCheck {
  return {
    id: checkId(model.documentId, sequence, check.kind),
    kind: check.kind,
    at: steps[check.atInstruction]!.id,
    ...(check.targetInstruction === undefined ? {} : { target: steps[check.targetInstruction]!.id }),
    ...(check.label === undefined ? {} : { label: check.label }),
    source: {
      references: {
        ...check.references,
        checkProvider: check.provider,
        afterEdge: check.afterEdge,
        ...(check.targetEdge === undefined ? {} : { targetEdge: check.targetEdge }),
        specVersion,
        compilerId
      }
    }
  };
}

const contextOf = (item: Emitted, sequence: number): LowerContext => ({
  sequence, actorId: item.session.personaId, touchpointId: item.session.touchpointId, entry: item.entry, references: item.references, where: whereOf(item), recognition: item.recognition
});

function stepFor(model: UjgModel, item: Emitted, sequence: number): ResolvedStep {
  return placed(model, item, lowerStep(model, item.instruction, contextOf(item, sequence)));
}

/** A step with the entry it opens and where its Graph node is declared. */
function placed<T extends EntryTarget>(model: UjgModel, item: Emitted, operation: T): T {
  const graphNodeId = operation.source!.references!.graphNodeId as string;
  return {
    ...operation, opensEntry: item.opensEntry,
    ...(item.entryOpening ? { entryOpening: entryOpeningFor(model, item.entryOpening) } : {}),
    source: { references: { ...operation.source!.references, specVersion, compilerId, sourceDocumentIds: model.nodeSources[graphNodeId] ?? [] } }
  };
}
