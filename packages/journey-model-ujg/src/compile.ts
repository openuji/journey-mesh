// The editor's-draft compiler: build the model, let the selected resolver propose paths, replay them through the
// kernel with checkpoints and openings, run selected check providers, then lower instructions and checks. The Scenario
// resolver is built in and the default; others and check providers come from model extensions or the caller (D1, D2).
import { immutableJourneyPlan, type JourneyPlan, type JourneyPlanOperation, type PlanCheck } from "@openuji/journey-execution-model";

import { unsupported, type CompileUjgJourneyPlanOptions, type ResolvedUjgDocumentGraph } from "./document.js";
import { lowerStep } from "./lowering/lower.js";
import { checkId } from "./lowering/refs.js";
import { entryOpeningFor } from "./lowering/resolvers/operability.js";
import { buildUjgModel } from "./model/build.js";
import type { UjgModel } from "./model/model.js";
import { expandScenario, selectScenario } from "./model/scenario.js";
import { collectChecks, type CheckProvider, type PlannedCheck } from "./planner/checks.js";
import { normalizeConditionAssumptions, type ConditionAssumptions } from "./planner/conditions.js";
import { replay, type ReplayedInstruction, type ScenarioReplayAuthority } from "./planner/replay.js";
import type { Resolver } from "./planner/resolver.js";
import { scenarioResolver, validateScenarioPolicies } from "./planner/resolvers/scenario/resolve.js";
import { whereOf } from "./planner/walk.js";
import { asKernelView, createKernel } from "./semantics/kernel.js";
import { specCommit, specVersion } from "./versions/ed/terms.js";

/** Identifies this binding of the pinned editor's draft. */
export const compilerId = `ujg:ed@${specCommit.slice(0, 12)}`;

/** Build deeply immutable Scenario authority from the selected Scenario and optional boolean premises. */
export function scenarioAuthority(
  model: UjgModel,
  selection?: string,
  conditionAssumptions?: ConditionAssumptions
): ScenarioReplayAuthority {
  const scenario = selectScenario(model, selection);
  const steps = expandScenario(model, scenario);
  const assumptions = conditionAssumptions === undefined ? undefined : normalizeConditionAssumptions(model, steps, conditionAssumptions);
  return Object.freeze({ scenario, steps, ...(assumptions ? { assumptions } : {}) });
}

export function compileEdJourneyPlan(graph: ResolvedUjgDocumentGraph, options: CompileUjgJourneyPlanOptions = {}): JourneyPlan {
  const model = buildUjgModel(graph);
  const kernel = createKernel(model);
  const { name, resolver, authority } = selectResolver(model, options);
  const checkProviders = selectCheckProviders(options);
  const proposals = resolver.resolve({ model, kernel: asKernelView(kernel), ...(options.journeyId === undefined ? {} : { selection: options.journeyId }) });
  const replayed = replay(model, { name, ...(resolver.policies ? { policies: resolver.policies } : {}) }, proposals, kernel, authority);
  const names = proposals.map((proposal) => proposal.name);
  const identity = { specVersion, compilerId, proposals: names };
  for (const key of Object.keys(identity)) if (Object.hasOwn(replayed.evidence, key)) unsupported(`Resolver ${name}: evidence ${key} is the compiler's own, not a resolver's`);
  const operations = replayed.instructions.map((item, sequence) => operationFor(model, item, sequence));
  const plannedChecks = collectChecks(model, replayed.moves, checkProviders);
  const checks = plannedChecks.map((check, sequence) => lowerCheck(model, check, operations, sequence));
  return immutableJourneyPlan({
    id: `${model.documentId}:plan:ujg-ed:${names.join("+")}`,
    source: { model: "ujg", documentId: model.documentId, references: { ...identity, ...replayed.evidence } },
    operations,
    ...(checks.length ? { checks } : {})
  });
}

type SelectedResolver = Readonly<{ name: string; resolver: Resolver; authority?: ScenarioReplayAuthority }>;

/** The selected resolver, by the name it was selected with, with its named policies and Scenario authority bound. */
function selectResolver(model: UjgModel, options: CompileUjgJourneyPlanOptions): SelectedResolver {
  const resolvers = options.resolvers ?? {};
  if (Object.hasOwn(resolvers, "scenario")) unsupported("Resolver scenario is built in; another resolver cannot take its name");
  const use = options.resolver?.use ?? "scenario";
  const policies = options.resolver?.policies ?? {};
  if (use === "scenario") {
    validateScenarioPolicies(policies);
    const authority = scenarioAuthority(model, options.journeyId, options.conditionAssumptions);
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

function operationFor(model: UjgModel, item: ReplayedInstruction, sequence: number): JourneyPlanOperation {
  const operation = lowerStep(model, item.instruction, {
    sequence, actorId: item.session.personaId, touchpointId: item.session.touchpointId, entry: item.entry, references: item.references, where: whereOf(item)
  });
  const graphNodeId = operation.source!.references!.graphNodeId as string;
  return {
    ...operation, opensEntry: item.opensEntry,
    ...(item.entryOpening ? { entryOpening: entryOpeningFor(model, item.entryOpening) } : {}),
    source: { references: { ...operation.source!.references, specVersion, compilerId, sourceDocumentIds: model.nodeSources[graphNodeId] ?? [] } }
  };
}
