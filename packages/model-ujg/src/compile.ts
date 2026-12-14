// The editor's-draft compiler: build the model, let the selected resolver propose paths, replay them through the
// kernel with checkpoints and openings, run selected check providers, then lower instructions and checks. The Scenario
// resolver is built in and the default; others and check providers come from model extensions or the caller.
import { immutableJourneyPlan, type JourneyPlan, type JourneyPlanOperation, type PlanCheck } from "@journey-mesh/execution-model";
import { operationOf, type ResolvedPath, type ResolvedStep, type ResolverSelection } from "@journey-mesh/plugin";

import { combineUjgDocumentGraphs } from "./imports.js";
import type { RepresentationInput } from "./representation.js";
import type { ResolvedUjgDocumentGraph } from "./document.js";
import { snapshot, unsupported } from "./errors.js";
import { completeMovement, lowerStep } from "./lowering/lower.js";
import { checkId } from "./lowering/refs.js";
import { entryOpeningFor } from "./lowering/resolvers/entry-binding.js";
import type { UjgModel } from "./model/model.js";
import { collectChecks, type CheckProvider, type PlannedCheck } from "./planner/checks.js";
import { replay, type ReplayedInstruction } from "./planner/replay.js";
import type { ConditionAssumptions } from "./planner/conditions.js";
import { asKernelView, createKernel } from "./planner/kernel.js";
import type { Resolver } from "./planner/resolver.js";
import { scenarioMemberOptions } from "./planner/resolvers/scenario/members.js";
import { scenarioResolver, validateScenarioPolicies } from "./planner/resolvers/scenario/resolve.js";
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
};

/** Identifies this binding of the pinned editor's draft. */
export const compilerId = `ujg:ed@${specCommit.slice(0, 12)}`;

/** The path with what the document graph declares for performing its movements. */
export function compileEdJourneyPlan(graph: ResolvedUjgDocumentGraph, options: CompileUjgJourneyPlanOptions = {}): JourneyPlan {
  const model = buildUjgModel(combineUjgDocumentGraphs(graph, options.availableDefinitions));
  const { steps, ...path } = pathOf(model, options);
  return immutableJourneyPlan({ ...path, operations: steps.map((step) => step.kind === "required-movement" ? completeMovement(model, step) : step) });
}

/** The path alone: each movement that takes user interaction is still open. */
export function resolveEdJourneyPath(graph: ResolvedUjgDocumentGraph, options: CompileUjgJourneyPlanOptions = {}): ResolvedPath {
  return snapshot(pathOf(buildUjgModel(combineUjgDocumentGraphs(graph, options.availableDefinitions)), options));
}

function pathOf(model: UjgModel, options: CompileUjgJourneyPlanOptions): ResolvedPath {
  const kernel = createKernel(model, options.representation);
  const { name, resolver, authority } = selectResolver(model, options);
  const checkProviders = selectCheckProviders(options);
  const proposals = resolver.resolve({ model, kernel: asKernelView(kernel), ...(options.journeyId === undefined ? {} : { selection: options.journeyId }), ...(options.resolver?.options === undefined ? {} : { options: options.resolver.options }) });
  const replayed = replay(model, { name, ...(resolver.policies ? { policies: resolver.policies } : {}) }, proposals, kernel, authority);
  if (replayed.executionProblems.length) unsupported(replayed.executionProblems[0]!);
  const names = proposals.map((proposal) => proposal.name);
  const identity = { specVersion, compilerId, proposals: names };
  for (const key of Object.keys(identity)) if (Object.hasOwn(replayed.evidence, key)) unsupported(`Resolver ${name}: evidence ${key} is the compiler's own, not a resolver's`);
  const steps = replayed.instructions.map((item, sequence) => stepFor(model, item, sequence));
  const operations = steps.map(operationOf);
  const plannedChecks = collectChecks(model, replayed.moves, checkProviders);
  const checks = plannedChecks.map((check, sequence) => lowerCheck(model, check, operations, sequence));
  return {
    id: `${model.documentId}:plan:ujg-ed:${names.join("+")}`,
    source: { model: "ujg", documentId: model.documentId, references: { ...identity, ...replayed.evidence } },
    steps,
    ...(checks.length ? { checks } : {})
  };
}

type SelectedResolver = Readonly<{ name: string; resolver: Resolver; authority?: ScenarioAuthority }>;

/** The selected resolver, by the name it was selected with, with its named policies and Scenario authority bound. */
function selectResolver(model: UjgModel, options: CompileUjgJourneyPlanOptions): SelectedResolver {
  const resolvers = options.resolvers ?? {};
  if (Object.hasOwn(resolvers, "scenario")) unsupported("Resolver scenario is built in; another resolver cannot take its name");
  const use = options.resolver?.use ?? "scenario";
  const policies = options.resolver?.policies ?? {};
  if (use === "scenario") {
    validateScenarioPolicies(policies);
    const authority = scenarioAuthority(model, options.journeyId, options.conditionAssumptions, scenarioMemberOptions(model, options.resolver?.options));
    return { name: use, resolver: scenarioResolver(policies, authority), authority };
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

function lowerCheck(model: UjgModel, check: PlannedCheck, operations: readonly JourneyPlanOperation[], sequence: number): PlanCheck {
  return {
    id: checkId(model.documentId, sequence, check.kind),
    kind: check.kind,
    at: operations[check.atInstruction]!.id,
    ...(check.targetInstruction === undefined ? {} : { target: operations[check.targetInstruction]!.id }),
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

function stepFor(model: UjgModel, item: ReplayedInstruction, sequence: number): ResolvedStep {
  const step = lowerStep(model, item.instruction, {
    sequence, actorId: item.session.personaId, touchpointId: item.session.touchpointId, entry: item.entry, references: item.references, where: whereOf(item)
  });
  return step.kind === "required-movement" ? { ...step, operation: placed(model, item, step.operation) } : placed(model, item, step);
}

/** An operation with the entry it opens and where its Graph node is declared. */
function placed<T extends JourneyPlanOperation>(model: UjgModel, item: ReplayedInstruction, operation: T): T {
  const graphNodeId = operation.source!.references!.graphNodeId as string;
  return {
    ...operation, opensEntry: item.opensEntry,
    ...(item.entryOpening ? { entryOpening: entryOpeningFor(model, item.entryOpening) } : {}),
    source: { references: { ...operation.source!.references, specVersion, compilerId, sourceDocumentIds: model.nodeSources[graphNodeId] ?? [] } }
  };
}
