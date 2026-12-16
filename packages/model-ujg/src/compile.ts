// The editor's-draft compiler: build the model, let the selected resolver propose paths, replay them through the
// kernel with checkpoints and openings, run selected check providers, then lower instructions and checks. The Scenario
// resolver is built in and the default; others and check providers come from model extensions or the caller.
import { immutableJourneyPlan, type EntryTarget, type JourneyPlan, type JourneySourceReferences, type PlanCheck } from "@journey-mesh/execution-model";
import type { PathFrontier, ResolvedPath, ResolvedStep, ResolverSelection } from "@journey-mesh/plugin";
import { digestOf } from "@journey-mesh/plugin/node";

import { combineUjgDocumentGraphs } from "./imports.js";
import { representationInformation, type RepresentationInput } from "./representation.js";
import type { Recognition } from "./modules/observability.js";
import type { ResolvedUjgDocumentGraph } from "./document.js";
import { invalid, snapshot, unsupported } from "./errors.js";
import { completeMovement, entryTargetOf, lowerStep, type LowerContext } from "./lowering/lower.js";
import { lowerRecognition, lowerSelection } from "./lowering/recognition.js";
import { checkId } from "./lowering/refs.js";
import { entryOpeningFor } from "./lowering/resolvers/entry-binding.js";
import type { UjgModel } from "./model/model.js";
import { collectChecks, type CheckProvider, type PlannedCheck } from "./planner/checks.js";
import { awaitsMember } from "./instruction.js";
import { describeFrontier } from "./planner/frontier.js";
import { noContinuation, type Resolved, type ResolutionHistory } from "./planner/history.js";
import { replay, replayLimit, type ReplayedInstruction } from "./planner/replay.js";
import type { ConditionAssumptions } from "./planner/conditions.js";
import { asKernelView, createKernel } from "./planner/kernel.js";
import { sessionId, type CompletionMode, type ConcreteFrontier, type PathProposal, type Resolver, type Selector } from "./planner/resolver.js";
import { collectProposal, driveSelector, semanticViewOf } from "./planner/selector.js";
import { scenarioOptions } from "./planner/resolvers/scenario/options.js";
import { defaultMaxMoves, scenarioSelector, type ScenarioCursor } from "./planner/resolvers/scenario/resolve.js";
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
  /** The resolution this one continues over more `representation`: it must do the same first, and must progress. */
  previous?: Resolved;
};

/**
 * A path, with what the next resolution has to continue: its history, and the frontier it ended at when it is not
 * complete. `stoppedAt` is the last thing its session did, which is where a page is read for what the frontier lacks.
 */
export type ResolvedEdPath = Omit<ResolvedPath, "history" | "frontier"> & Readonly<{ history: ResolutionHistory; frontier?: ConcreteFrontier; stoppedAt?: EntryTarget }>;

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

function planOf(model: UjgModel, { steps, frontier, history: _history, stoppedAt: _stoppedAt, ...path }: ResolvedEdPath): JourneyPlan {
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
 * The path alone, and where it ends at a frontier, what an executor is asked to recognize there: the members of a
 * collection, or the value that an object declares for the entry it selects. What nothing can observe is refused here, and
 * not when the path is only resolved.
 */
export function resolveEdAcquisition(graph: ResolvedUjgDocumentGraph, options: CompileUjgJourneyPlanOptions = {}): AcquiringEdPath {
  const model = buildUjgModel(combineUjgDocumentGraphs(graph, options.availableDefinitions));
  const path = pathOf(model, options);
  const { frontier, stoppedAt } = path;
  if (!frontier || !stoppedAt) return snapshot(path);
  const { recognition } = representationInformation(model, options.representation);
  const asked = frontier.kind === "selection" ? { selection: lowerSelection(model, frontier, recognition) } : { recognition: lowerRecognition(model, { ...frontier, arrival: frontier.kind === "arrival" }, recognition) };
  return snapshot({ ...path, acquisition: { target: stoppedAt, identity: frontier, ...asked } });
}

function pathOf(model: UjgModel, options: CompileUjgJourneyPlanOptions): ResolvedEdPath {
  const kernel = createKernel(model, options.representation);
  const kernelView = asKernelView(kernel);
  const selected = selectResolver(model, options);
  const checkProviders = selectCheckProviders(options);
  const { name, authority, completion, proposals, policies } = resolveProposals(model, kernelView, selected, options);
  const replayed = replay(model, { name, ...(policies ? { policies } : {}) }, proposals, kernel, authority, completion);
  if (replayed.executionProblems.length) unsupported(replayed.executionProblems[0]!);
  const names = proposals.map((proposal) => proposal.name);
  const { history, frontier } = replayed;
  requireContinuation(options.previous, { history, frontier });
  const identity = identityOf(name, names, replayed.evidence, options, history);
  const { recognition } = kernel.representation;
  // At a frontier the observations that wait for a member are not lowered, and checks wait for the path that ends.
  const steps = replayed.instructions.flatMap((item, sequence) => frontier && awaitsMember(model.graph, item.instruction) ? [] : [stepFor(model, item, sequence, recognition)]);
  const checks = frontier ? [] : collectChecks(model, replayed.moves, checkProviders).map((check, sequence) => lowerCheck(model, check, steps, sequence));
  const stoppedAt = frontier && stoppedAtOf(model, replayed.instructions, frontier, recognition);
  return {
    id: `${model.documentId}:plan:ujg-ed:${names.join("+")}`,
    source: { model: "ujg", documentId: model.documentId, references: { ...identity, ...replayed.evidence } },
    steps, history,
    ...(frontier ? { frontier } : {}),
    ...(stoppedAt ? { stoppedAt } : {}),
    ...(checks.length ? { checks } : {})
  };
}

/** What a resolution continues has to be what it was, extended. */
function requireContinuation(previous: Resolved | undefined, now: Resolved): void {
  const stalled = previous && noContinuation(previous, now);
  if (stalled) unsupported(stalled);
}

/**
 * What identifies this resolution, which no resolver's evidence may claim. Given what a page showed, the digest of what
 * was resolved is part of it: a plan compiled later from the same information has to do the same.
 */
function identityOf(resolver: string, proposals: readonly string[], evidence: JourneySourceReferences, options: CompileUjgJourneyPlanOptions, history: ResolutionHistory): JourneySourceReferences {
  const identity = { specVersion, compilerId, proposals, ...(options.representation === undefined ? {} : { resolution: digestOf(history) }) };
  for (const key of Object.keys(identity)) if (Object.hasOwn(evidence, key)) unsupported(`Resolver ${resolver}: evidence ${key} is the compiler's own, not a resolver's`);
  return identity;
}

/** The last thing the session of a frontier did, which may be an observation that waits for the information, and so is not a step. */
function stoppedAtOf(model: UjgModel, instructions: readonly ReplayedInstruction[], { session }: ConcreteFrontier, recognition: Recognition): EntryTarget | undefined {
  const sequence = instructions.reduce((last, item, index) => sessionId(item.session) === sessionId(session) ? index : last, -1);
  const item = instructions[sequence];
  return item && placed(model, item, entryTargetOf(model, item.instruction, contextOf(item, sequence, recognition)));
}

type SelectedResolver =
  | Readonly<{ name: string; selector: Selector<ScenarioCursor>; authority: ScenarioAuthority; maxSteps: number }>
  | Readonly<{ name: string; resolver: Resolver }>;

function resolveProposals(model: UjgModel, kernel: ReturnType<typeof asKernelView>, selected: SelectedResolver, options: CompileUjgJourneyPlanOptions): Readonly<{
  name: string; proposals: readonly PathProposal[]; authority?: ScenarioAuthority; completion?: CompletionMode; policies?: Resolver["policies"];
}> {
  if ("selector" in selected) {
    const { proposal } = driveSelector(model, kernel, selected.authority.scenario, selected.selector, selected.maxSteps);
    return { name: selected.name, proposals: [proposal], authority: selected.authority, ...(selected.selector.completion ? { completion: selected.selector.completion } : {}) };
  }
  const { name, resolver } = selected;
  const raw = resolver.resolve({ model, kernel, ...(options.journeyId === undefined ? {} : { selection: options.journeyId }), ...(options.resolver?.options === undefined ? {} : { options: options.resolver.options }) });
  const total = raw.length + raw.reduce((sum, proposal) => sum + proposal.steps.length, 0);
  const emptyView = semanticViewOf(new Map(), kernel);
  const proposals = total > replayLimit ? raw : raw.map((proposal) => collectProposal(model, emptyView, proposal));
  return { name, proposals, ...(resolver.policies ? { policies: resolver.policies } : {}) };
}

/** The selected selector or resolver, by the name it was selected with, with policies and Scenario authority bound. */
function selectResolver(model: UjgModel, options: CompileUjgJourneyPlanOptions): SelectedResolver {
  const resolvers = options.resolvers ?? {};
  if (Object.hasOwn(resolvers, "scenario")) unsupported("Resolver scenario is built in; another resolver cannot take its name");
  const use = options.resolver?.use ?? "scenario";
  const policies = options.resolver?.policies ?? {};
  if (use === "scenario") {
    if (Object.keys(policies).length) unsupported("Resolver scenario has no named policies; it accepts none");
    const parsed = scenarioOptions(model, options.resolver?.options);
    const authority = scenarioAuthority(model, options.journeyId, options.conditionAssumptions, parsed.members);
    return { name: use, selector: scenarioSelector(model, parsed, authority), authority, maxSteps: parsed.select === undefined ? defaultMaxMoves : replayLimit };
  }
  const available = ["scenario", ...Object.keys(resolvers)];
  if (!Object.hasOwn(resolvers, use)) unsupported(`Unknown resolver ${use}; available: ${available.join(", ")}`);
  const base = resolvers[use]!;
  const resolver = bindCustomPolicies(use, base, policies);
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

const contextOf = (item: ReplayedInstruction, sequence: number, recognition: Recognition): LowerContext => ({
  sequence, actorId: item.session.personaId, touchpointId: item.session.touchpointId, entry: item.entry, references: item.references, where: whereOf(item), recognition
});

function stepFor(model: UjgModel, item: ReplayedInstruction, sequence: number, recognition: Recognition): ResolvedStep {
  return placed(model, item, lowerStep(model, item.instruction, contextOf(item, sequence, recognition)));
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
