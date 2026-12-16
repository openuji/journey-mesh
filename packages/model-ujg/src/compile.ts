// The editor's-draft compiler: build the model, let the selected resolver propose paths, replay them through the
// kernel with checkpoints and openings, run selected check providers, then lower instructions and checks. The Scenario
// resolver is built in and the default; others and check providers come from model extensions or the caller. Where the
// built-in resolver lacks concrete information, it is read once, kept in order, and given back to resolve offline.
import { immutableJourneyPlan, type EntryTarget, type JourneyPlan, type JourneySourceReferences, type PlanCheck } from "@journey-mesh/execution-model";
import { canonicalJson } from "@journey-mesh/core";
import type { PathFrontier, RecognizedMembers, RecognizedSelection, ResolvedPath, ResolvedStep, ResolverSelection } from "@journey-mesh/plugin";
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
import { describeFrontier } from "./planner/frontier.js";
import type { ResolutionHistory } from "./planner/history.js";
import { driving, replay, replayLimit, type Reached, type Replay, type ReplayedInstruction } from "./planner/replay.js";
import { beginRealization } from "./planner/realization.js";
import type { ConditionAssumptions } from "./planner/conditions.js";
import { asKernelView, createKernel, type SemanticKernel } from "./planner/kernel.js";
import type { CompletionMode, ConcreteFrontier, Resolver } from "./planner/resolver.js";
import type { Selector } from "./planner/selector.js";
import { scenarioOptions } from "./planner/resolvers/scenario/options.js";
import { defaultMaxMoves, scenarioSelector } from "./planner/resolvers/scenario/resolve.js";
import { scenarioAuthority, type ScenarioAuthority } from "./planner/authority.js";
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

/** What a page showed at one request of a resolution: the frontier it was made at, after `at` records of history. */
export type Acquisition = Readonly<{ at: number; frontier: ConcreteFrontier; recognized: Recognized }>;

/**
 * A path, with its history and, when it is not complete, the frontier it ended at. `stoppedAt` is the last thing its
 * session did, which is where a page is read for what the frontier lacks.
 */
export type ResolvedEdPath = Omit<ResolvedPath, "frontier" | "acquired"> & Readonly<{
  history: ResolutionHistory;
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

function planOf(model: UjgModel, { steps, frontier, history: _history, stoppedAt: _stoppedAt, acquired: _acquired, ...path }: ResolvedEdPath): JourneyPlan {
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
 * The path resolved forward. At each frontier `acquire` is given the path as far as it goes and what an executor is
 * asked there, and resolution goes on with what it reads; without `acquire` the path ends at the first. What nothing can
 * observe is refused here, and not when the path is only resolved.
 */
export async function acquireEdJourneyPath(
  graph: ResolvedUjgDocumentGraph,
  options: CompileUjgJourneyPlanOptions = {},
  acquire?: (path: AcquiringEdPath) => Promise<Recognized>
): Promise<AcquiringEdPath> {
  const model = buildUjgModel(combineUjgDocumentGraphs(graph, options.availableDefinitions));
  // A recorded path is resolved from what was read for it, and nothing is read for it again.
  if (options.acquired) return snapshot(pathOf(model, options));
  const resolution = resolving(model, options);
  let next = resolution.next();
  while (!next.done) {
    const { path, request, resumable } = next.value;
    if (!acquire) return snapshot({ ...path(), ...request() });
    if (!resumable) unsupported(`A resolver which states whole paths cannot go past information it lacks, at ${describeFrontier(path().frontier!)}`);
    const asked = { ...path(), ...request() };
    if (!asked.acquisition) return refuseFrontier(asked.frontier!);
    next = resolution.next(await acquire(snapshot(asked)));
  }
  return snapshot(next.value);
}

/** A resolution that has stopped for information: the path as far as it goes, which an answer takes further. */
type Stop = Readonly<{
  at: number;
  /** Whether the resolution can go on from here with an answer. */
  resumable: boolean;
  path: () => ResolvedEdPath;
  /** What an executor is asked, where it can be asked at all. */
  request: () => Readonly<{ acquisition?: PathFrontier }>;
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
function recordedFor(entry: Acquisition | undefined, { at, path }: Stop): Recognized {
  const frontier = path().frontier!;
  if (!entry) return unsupported(`Nothing was recorded for ${describeFrontier(frontier)}: materialise again`);
  if (entry.at !== at || canonicalJson(entry.frontier) !== canonicalJson(frontier)) {
    unsupported(`What was recorded next was read for ${describeFrontier(entry.frontier)}, but ${describeFrontier(frontier)} is asked for now: materialise again`);
  }
  return entry.recognized;
}

/** What one resolution lowers its replays with. */
type Lowering = Readonly<{
  model: UjgModel;
  options: CompileUjgJourneyPlanOptions;
  resolver: string;
  checkProviders: ReturnType<typeof selectCheckProviders>;
  acquired: readonly Acquisition[];
}>;

/** What is kept of an answer. Where focus was is nothing that is resolved from, and differs between input modes. */
const kept = (recognized: Recognized): Recognized =>
  "arrival" in recognized && recognized.arrival ? { ...recognized, arrival: { intended: recognized.arrival.intended } } : recognized;

/**
 * The one resolution: it stops at each frontier it reaches and goes on with an answer. Given none it ends there, which a
 * resolver that states whole paths always does.
 */
function* resolving(model: UjgModel, options: CompileUjgJourneyPlanOptions): Generator<Stop, ResolvedEdPath, Recognized | undefined> {
  const kernel = createKernel(model, options.representation);
  const selected = selectResolver(model, options);
  const acquired: Acquisition[] = [];
  const lowering: Lowering = { model, options, resolver: selected.name, checkProviders: selectCheckProviders(options), acquired };
  if (!("selector" in selected)) {
    const { names, replayed } = proposed(model, kernel, selected, options);
    const path = () => lowered(lowering, names, replayed);
    if (replayed.frontier) yield { at: replayed.history.length, resumable: false, path, request: () => requestOf(model, replayed, path()) };
    return path();
  }
  const { name, authority, completion, selector, maxSteps } = selected;
  const names = [authority.scenario];
  const steps = driving(beginRealization(model, { name }, kernel, authority, completion), authority.scenario, selector, maxSteps);
  let next = steps.next();
  while (!next.done) {
    const reached: Reached = next.value;
    const path = () => lowered(lowering, names, reached.replay);
    const recognized = yield { at: reached.at, resumable: true, path, request: () => requestOf(model, reached.replay, path()) };
    if (recognized) acquired.push({ at: reached.at, frontier: reached.frontier, recognized: kept(recognized) });
    next = steps.next(recognized && acquiredInput(model, reached.frontier, recognized, options.readingOrder));
  }
  return lowered(lowering, names, next.value);
}

/** What an executor is asked at the frontier a replay ends at, on the page its session stopped on. */
function requestOf(model: UjgModel, { frontier, located }: Replay, { stoppedAt }: ResolvedEdPath): Readonly<{ acquisition?: PathFrontier }> {
  if (!frontier || !stoppedAt) return {};
  const asked = frontier.kind === "selection" ? { selection: lowerSelection(model, frontier, located!) } : { recognition: lowerRecognition(model, { ...frontier, arrival: frontier.kind === "arrival" }, located!) };
  return { acquisition: { target: stoppedAt, identity: frontier, ...asked } };
}

function lowered({ model, options, resolver, checkProviders, acquired }: Lowering, names: readonly string[], replayed: Replay): ResolvedEdPath {
  const { history, frontier } = replayed;
  const given = options.representation !== undefined || acquired.length > 0;
  const identity = identityOf(resolver, names, replayed.evidence, given ? history : undefined);
  const steps = replayed.instructions.map((item, sequence) => stepFor(model, item, sequence));
  const checks = frontier ? [] : collectChecks(model, replayed.moves, checkProviders).map((check, sequence) => lowerCheck(model, check, steps, sequence));
  const stoppedAt = replayed.stoppedAt && stoppedAtOf(model, replayed, replayed.stoppedAt);
  return {
    id: `${model.documentId}:plan:ujg-ed:${names.join("+")}`,
    source: { model: "ujg", documentId: model.documentId, references: { ...identity, ...replayed.evidence } },
    steps, history,
    ...(frontier ? { frontier } : {}),
    ...(stoppedAt ? { stoppedAt } : {}),
    ...(acquired.length ? { acquired: [...acquired] } : {}),
    ...(checks.length ? { checks } : {})
  };
}

/** Verifies the whole paths that a resolver proposes. */
function proposed(model: UjgModel, kernel: SemanticKernel, { name, resolver }: Extract<SelectedResolver, { resolver: Resolver }>, options: CompileUjgJourneyPlanOptions): Readonly<{ names: readonly string[]; replayed: Replay }> {
  const proposals = resolver.resolve({
    model, kernel: asKernelView(kernel),
    ...(options.journeyId === undefined ? {} : { selection: options.journeyId }),
    ...(options.resolver?.options === undefined ? {} : { options: options.resolver.options })
  });
  const replayed = replay(model, { name, ...(resolver.policies ? { policies: resolver.policies } : {}) }, proposals, kernel);
  return { names: proposals.map((proposal) => proposal.name), replayed };
}

/**
 * What identifies this resolution, which no resolver's evidence may claim. Given what a page showed, the digest of what
 * was resolved is part of it: a plan compiled later from the same information has to do the same.
 */
function identityOf(resolver: string, proposals: readonly string[], evidence: JourneySourceReferences, history: ResolutionHistory | undefined): JourneySourceReferences {
  const identity = { specVersion, compilerId, proposals, ...(history === undefined ? {} : { resolution: digestOf(history) }) };
  for (const key of Object.keys(identity)) if (Object.hasOwn(evidence, key)) unsupported(`Resolver ${resolver}: evidence ${key} is the compiler's own, not a resolver's`);
  return identity;
}

/** The step the frontier's session last took; an observation that waits for its member takes the place after them all. */
function stoppedAtOf(model: UjgModel, { instructions }: Replay, item: ReplayedInstruction): EntryTarget {
  const index = instructions.indexOf(item);
  return placed(model, item, entryTargetOf(model, item.instruction, contextOf(item, index < 0 ? instructions.length : index)));
}

/** The built-in Scenario selector with its authority, or a resolver bound with its policies; `name` is what selected it. */
type SelectedResolver = Readonly<{ name: string }> & (
  | Readonly<{ authority: ScenarioAuthority; completion: CompletionMode; selector: Selector; maxSteps: number }>
  | Readonly<{ resolver: Resolver }>
);

function selectBuiltinScenario(model: UjgModel, options: CompileUjgJourneyPlanOptions): SelectedResolver {
  const parsed = scenarioOptions(model, options.resolver?.options);
  const selected = (parsed.select ?? []).flatMap((item) => typeof item === "object" && "member" in item ? [{ id: item.member.collection, collection: item.member.collection, locators: [item.member.locator] }] : []);
  const authority = scenarioAuthority(model, options.journeyId, options.conditionAssumptions, parsed.members, selected);
  const maxSteps = parsed.select === undefined ? defaultMaxMoves : replayLimit;
  return { name: "scenario", authority, completion: parsed.completion, selector: scenarioSelector(model, parsed, authority), maxSteps };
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

const contextOf = (item: ReplayedInstruction, sequence: number): LowerContext => ({
  sequence, actorId: item.session.personaId, touchpointId: item.session.touchpointId, entry: item.entry, references: item.references, where: whereOf(item), recognition: item.recognition
});

function stepFor(model: UjgModel, item: ReplayedInstruction, sequence: number): ResolvedStep {
  return placed(model, item, lowerStep(model, item.instruction, contextOf(item, sequence)));
}

/** A step with the entry it opens and where its Graph node is declared. */
function placed<T extends EntryTarget>(model: UjgModel, item: ReplayedInstruction, operation: T): T {
  const graphNodeId = operation.source!.references!.graphNodeId as string;
  return {
    ...operation, opensEntry: item.opensEntry,
    ...(item.entryOpening ? { entryOpening: entryOpeningFor(model, item.entryOpening) } : {}),
    source: { references: { ...operation.source!.references, specVersion, compilerId, sourceDocumentIds: model.nodeSources[graphNodeId] ?? [] } }
  };
}
