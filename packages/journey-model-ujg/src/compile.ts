// The editor's-draft compiler: build the model, let the selected resolver propose paths, replay them through the
// kernel with checkpoints and openings, then lower each instruction. The Scenario resolver is built in and the
// default; others come from model extensions or the caller. What a resolver's selection names is its own (D1, D2).
import { immutableJourneyPlan, type JourneyPlan, type JourneyPlanOperation } from "@openuji/journey-execution-model";

import { unsupported, type CompileUjgJourneyPlanOptions, type ResolvedUjgDocumentGraph } from "./document.js";
import { lowerStep } from "./lowering/lower.js";
import { entryOpeningFor } from "./lowering/resolvers/operability.js";
import { buildUjgModel } from "./model/build.js";
import type { UjgModel } from "./model/model.js";
import { replay, type ReplayedInstruction } from "./planner/replay.js";
import type { Resolver } from "./planner/resolver.js";
import { scenarioResolver } from "./planner/resolvers/scenario/resolve.js";
import { whereOf } from "./planner/walk.js";
import { asKernelView, createKernel } from "./semantics/kernel.js";
import { specCommit, specVersion } from "./versions/ed/terms.js";

/** Identifies this binding of the pinned editor's draft. */
export const compilerId = `ujg:ed@${specCommit.slice(0, 12)}`;

export function compileEdJourneyPlan(graph: ResolvedUjgDocumentGraph, options: CompileUjgJourneyPlanOptions = {}): JourneyPlan {
  const model = buildUjgModel(graph);
  const kernel = createKernel(model);
  const { name, resolver } = selectResolver(options);
  const proposals = resolver.resolve({ model, kernel: asKernelView(kernel), ...(options.journeyId === undefined ? {} : { selection: options.journeyId }) });
  const replayed = replay(model, { name, ...(resolver.policies ? { policies: resolver.policies } : {}) }, proposals, kernel);
  const names = proposals.map((proposal) => proposal.name);
  const identity = { specVersion, compilerId, proposals: names };
  for (const key of Object.keys(identity)) if (Object.hasOwn(replayed.evidence, key)) unsupported(`Resolver ${name}: evidence ${key} is the compiler's own, not a resolver's`);
  return immutableJourneyPlan({
    id: `${model.documentId}:plan:ujg-ed:${names.join("+")}`,
    source: { model: "ujg", documentId: model.documentId, references: { ...identity, ...replayed.evidence } },
    operations: replayed.instructions.map((item, sequence) => operationFor(model, item, sequence))
  });
}

/** The selected resolver, by the name it was selected with, with its named policies bound before it resolves anything. */
function selectResolver(options: CompileUjgJourneyPlanOptions): Readonly<{ name: string; resolver: Resolver }> {
  const resolvers = options.resolvers ?? {};
  if (Object.hasOwn(resolvers, "scenario")) unsupported("Resolver scenario is built in; another resolver cannot take its name");
  const available: Readonly<Record<string, Resolver>> = { scenario: scenarioResolver(), ...resolvers };
  const use = options.resolver?.use ?? "scenario";
  if (!Object.hasOwn(available, use)) unsupported(`Unknown resolver ${use}; available: ${Object.keys(available).join(", ")}`);
  const resolver = available[use];
  const policies = options.resolver?.policies ?? {};
  if (!Object.keys(policies).length) return { name: use, resolver };
  if (!resolver.bind) return unsupported(`Resolver ${use} has no named policies; it accepts none`);
  return { name: use, resolver: resolver.bind(policies) };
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
