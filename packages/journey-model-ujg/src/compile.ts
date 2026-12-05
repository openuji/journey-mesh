// The editor's-draft compiler: build the model, let the resolver propose paths, replay them through the kernel with
// checkpoints and openings, then lower each instruction. Selection follows D1 and D2.
import { immutableJourneyPlan, type JourneyPlan, type JourneyPlanOperation } from "@openuji/journey-execution-model";

import type { CompileUjgJourneyPlanOptions, ResolvedUjgDocumentGraph } from "./document.js";
import { lowerStep } from "./lowering/lower.js";
import { entryOpeningFor } from "./lowering/resolvers/operability.js";
import { buildUjgModel } from "./model/build.js";
import type { UjgModel } from "./model/model.js";
import { replay, type ReplayedInstruction } from "./planner/replay.js";
import { scenarioResolver } from "./planner/resolve.js";
import { whereOf } from "./planner/walk.js";
import { kernelView } from "./semantics/kernel.js";
import { specCommit, specVersion } from "./versions/ed/terms.js";

/** Identifies this binding of the pinned editor's draft. */
export const compilerId = `ujg:ed@${specCommit.slice(0, 12)}`;

export function compileEdJourneyPlan(graph: ResolvedUjgDocumentGraph, options: CompileUjgJourneyPlanOptions = {}): JourneyPlan {
  const model = buildUjgModel(graph);
  const resolver = scenarioResolver({ choices: options.executionChoices ?? [] });
  const proposals = resolver.resolve({ model, kernel: kernelView(model), ...(options.journeyId === undefined ? {} : { selection: options.journeyId }) });
  const replayed = replay(model, resolver.name, proposals);
  const names = proposals.map((proposal) => proposal.name);
  return immutableJourneyPlan({
    id: `${model.documentId}:plan:ujg-ed:${names.join("+")}`,
    source: { model: "ujg", documentId: model.documentId, references: { specVersion, compilerId, proposals: names, ...replayed.evidence } },
    operations: replayed.instructions.map((item, sequence) => operationFor(model, item, sequence))
  });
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
